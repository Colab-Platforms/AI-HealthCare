/**
 * Correct or add foods in the `foods` collection with nutrition from an OpenAI GPT model.
 *
 *   # 1. Fix wrong nutrition of existing foods (by foodId)
 *   node scripts/foodDb/fixFoodNutrition.js fix THF-00012 THF-00345            # dry run: old vs new
 *   node scripts/foodDb/fixFoodNutrition.js fix THF-00012 THF-00345 --apply    # writes
 *
 *   # 2. Add foods that are missing (by name)
 *   node scripts/foodDb/fixFoodNutrition.js add "Ragi Mudde" "Paneer Bhurji"            # dry run
 *   node scripts/foodDb/fixFoodNutrition.js add "Ragi Mudde" "Paneer Bhurji" --apply    # creates
 *
 *   # Many at once: one foodId (fix) or name (add) per line, # for comments
 *   node scripts/foodDb/fixFoodNutrition.js add --file foods-to-add.txt --apply
 *
 * Options:
 *   --apply           write to the DB (without it nothing is saved)
 *   --model <name>    GPT model (default gpt-4.1; env FOOD_FIX_MODEL)
 *   --force           fix: also overwrite admin-verified foods and save values that fail the checks
 *                     add: also create when a very similar food already exists, or the checks fail
 *   --pending         add: save as ai_pending (admin review queue) instead of estimated
 *
 * AI provider: OPENAI_API_KEY in .env → api.openai.com directly; otherwise OPENROUTER_API_KEY
 * (model sent as openai/<model>). Database: USE_STAGING_DB=true → staging, else production.
 *
 * What gets written
 *  fix: nutritionPer100g (all 13 fields), the high_sugar tag, dataQuality (reviewedAt/reviewNote so
 *       a later seed re-import does not overwrite the fix; stale macro flags cleared), source.aiModel.
 *  add: a full food document in the same shape as the app's AI fallback (services/foodDb/aiFoodFallback.js):
 *       classification, serving, allergens, tags, GI, ingredients, with a THF-A… foodId.
 *  Every applied change is appended to data/foodDb/nutritionFixes.log.jsonl (old + new values) for undo.
 */
const path = require('path');
const fs = require('fs');
const dns = require('dns');
const axios = require('axios');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

// Same as importFoodSeed.js: some local resolvers refuse Atlas SRV lookups.
if (!process.env.RENDER && !process.env.VERCEL && !process.env.RAILWAY_ENVIRONMENT_ID && process.env.FORCE_PUBLIC_DNS !== 'false') {
  dns.setServers(['8.8.8.8', '1.1.1.1']);
}
mongoose.set('autoIndex', false);

const Food = require('../../models/Food');
const V = require('../../services/foodDb/vocab');
const checks = require('../../services/foodDb/foodChecks');
const M = require('../../services/foodDb/foodMatcher');
const C = require('../../services/foodDb/classify');
const { buildAiFood, buildPrompt, nextAiFoodId } = require('../../services/foodDb/aiFoodFallback');
const { tokens } = require('../../services/foodDb/normalize');
const { parseJsonResponse } = require('../../services/openrouterAI');

// ── args ────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const MODE = argv[0];
const flag = (f) => argv.includes(`--${f}`);
const opt = (f) => { const i = argv.indexOf(`--${f}`); return i > -1 ? argv[i + 1] : undefined; };
const APPLY = flag('apply');
const FORCE = flag('force');
const PENDING = flag('pending');
const MODEL = (opt('model') || process.env.FOOD_FIX_MODEL || 'gpt-4.1').replace(/^openai\//, '');
const KCAL_TOLERANCE = 0.2;
const LINK_MIN_SCORE = 0.85;
const LOG_FILE = path.join(__dirname, '..', '..', 'data', 'foodDb', 'nutritionFixes.log.jsonl');

function readInputs() {
  const valueFlags = new Set(['--model', '--file']);
  const list = [];
  for (let i = 1; i < argv.length; i += 1) {
    if (valueFlags.has(argv[i])) { i += 1; continue; }
    if (!argv[i].startsWith('--')) list.push(argv[i]);
  }
  const file = opt('file');
  if (file) {
    const lines = fs.readFileSync(path.resolve(file), 'utf8').split(/\r?\n/);
    for (const l of lines) { const v = l.replace(/#.*/, '').trim(); if (v) list.push(v); }
  }
  return [...new Set(list.map((s) => s.trim()).filter(Boolean))];
}

function usage(msg) {
  if (msg) console.error(`\n${msg}`);
  console.error(`
Usage:
  node scripts/foodDb/fixFoodNutrition.js fix <foodId...> [--apply]
  node scripts/foodDb/fixFoodNutrition.js add "<food name>"... [--apply]
  options: --file list.txt  --model gpt-4.1  --force  --pending`);
  process.exit(1);
}

// ── GPT call ────────────────────────────────────────────────────────────────
const SYSTEM = 'You are a food composition database for Indian and global foods. Respond ONLY with valid JSON.';

async function askGpt(prompt) {
  const direct = Boolean(process.env.OPENAI_API_KEY?.trim());
  const url = direct ? 'https://api.openai.com/v1/chat/completions' : 'https://openrouter.ai/api/v1/chat/completions';
  const key = (direct ? process.env.OPENAI_API_KEY : process.env.OPENROUTER_API_KEY)?.trim();
  if (!key) throw new Error('Set OPENAI_API_KEY or OPENROUTER_API_KEY in .env');
  const body = {
    model: direct ? MODEL : `openai/${MODEL}`,
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }],
    temperature: 0,
    max_tokens: 1500,
    response_format: { type: 'json_object' },
  };
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const resp = await axios.post(url, body, {
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'Take Health food DB fix' },
        timeout: 60000,
      });
      const text = resp.data?.choices?.[0]?.message?.content;
      if (!text) throw new Error('empty response');
      return parseJsonResponse(text);
    } catch (err) {
      lastErr = new Error(err.response?.data?.error?.message || err.message);
    }
  }
  throw lastErr;
}

function fixPrompt(food) {
  const ing = (food.ingredients || []).map((i) => (i.gramsPerServing ? `${i.name} ${i.gramsPerServing} g` : i.name)).join(', ');
  const ctx = [
    food.aliases?.length && `Also called: ${food.aliases.slice(0, 8).join(', ')}`,
    food.description && `Description: ${food.description}`,
    food.classification?.category && `Category: ${food.classification.category} (${food.classification.cuisine || 'indian'} cuisine)`,
    food.serving?.defaultGrams && `One ${food.serving.defaultUnit} ≈ ${food.serving.defaultGrams} g`,
    ing && `Main ingredients (one serving): ${ing}`,
  ].filter(Boolean).join('\n');
  return `Give accurate nutrition for the food "${food.name}".
${ctx}

RULES
- Per 100 g of the food AS EATEN (cooked / prepared the usual home way), using IFCT 2017 for Indian foods, else USDA FoodData Central.
- calories must equal 4×protein + 4×carbs + 9×fats within 10 %.
- Units: calories kcal; protein, carbs, fats, fiber, sugar, satFat in g; sodium, cholesterol, potassium, calcium, iron, vitaminC in mg.
- Use 0 when the food truly has none (e.g. cholesterol in plant foods).

Return exactly this JSON:
{"nutritionPer100g": {"calories": 0, "protein": 0, "carbs": 0, "fats": 0, "fiber": 0, "sugar": 0, "sodium": 0, "satFat": 0, "cholesterol": 0, "potassium": 0, "calcium": 0, "iron": 0, "vitaminC": 0}, "confidence": "high|medium|low", "note": "one short line on the basis used"}`;
}

// ── helpers ─────────────────────────────────────────────────────────────────
const r2 = (n) => Math.round(n * 100) / 100;
const numOrNull = (v) => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) && n >= 0 ? r2(n) : null; };
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NUTRIENTS = Object.keys(V.NUTRIENT_UNITS.nutritionPer100g);

function nutritionChecks(n, category) {
  const problems = [];
  for (const k of ['calories', 'protein', 'carbs', 'fats']) if (n[k] == null) problems.push(`${k} missing`);
  if (n.calories != null) {
    const kc = checks.kcalCheck(n, KCAL_TOLERANCE);
    if (!kc.ok) problems.push(`calories ${n.calories} vs macros ${kc.calc}`);
    problems.push(...checks.rangeCheck(n, category).filter((x) => !x.endsWith('missing')));
  }
  return problems;
}

function printTable(oldN, newN) {
  const rows = NUTRIENTS.map((k) => {
    const unit = V.NUTRIENT_UNITS.nutritionPer100g[k];
    const o = oldN?.[k];
    const nw = newN[k];
    const changed = o !== nw ? (o == null ? '  new' : `  ${nw - o > 0 ? '+' : ''}${r2(nw - o)}`) : '';
    return `    ${k.padEnd(12)} ${String(o ?? '-').padStart(9)} → ${String(nw ?? '-').padStart(9)} ${unit.padEnd(4)}${changed}`;
  });
  console.log(`    ${'per 100 g'.padEnd(12)} ${'old'.padStart(9)}   ${'new'.padStart(9)}`);
  console.log(rows.join('\n'));
}

function writeLog(entry) {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  fs.appendFileSync(LOG_FILE, `${JSON.stringify({ at: new Date().toISOString(), model: MODEL, ...entry })}\n`);
}

// ── fix ─────────────────────────────────────────────────────────────────────
async function fixOne(foodId) {
  console.log(`\n── ${foodId}`);
  const food = await Food.findOne({ foodId }).lean();
  if (!food) return { status: 'not_found', foodId };
  console.log(`  ${food.name}  (${food.classification?.category || '-'}, status ${food.dataQuality?.status}, source ${food.source?.primary})`);
  if (food.dataQuality?.status === 'verified' && !FORCE) {
    console.log('  Skipped: admin-verified food. Use --force to overwrite.');
    return { status: 'skipped', foodId };
  }

  const raw = await askGpt(fixPrompt(food));
  const n = {};
  for (const k of NUTRIENTS) n[k] = numOrNull(raw?.nutritionPer100g?.[k]);
  printTable(food.nutritionPer100g, n);
  if (raw?.confidence || raw?.note) console.log(`  GPT: confidence ${raw.confidence || '?'}${raw.note ? ` — ${raw.note}` : ''}`);

  const problems = nutritionChecks(n, food.classification?.category);
  if (problems.length) {
    console.log(`  ⚠ Checks failed: ${problems.join('; ')}`);
    if (!FORCE) return { status: 'failed_checks', foodId };
  }
  if (!APPLY) return { status: 'dry_run', foodId };

  const tags = new Set(food.tags || []);
  if ((n.sugar ?? 0) >= 15) tags.add('high_sugar'); else tags.delete('high_sugar');
  const flags = (food.dataQuality?.flags || []).filter((f) => problems.length || !['macros_inconsistent', 'out_of_range', 'oil_dominant'].includes(f));
  const estimated = new Set([...(food.dataQuality?.estimatedFields || []), 'nutritionPer100g']);
  const old = food.nutritionPer100g;
  const note = `Nutrition corrected by ${MODEL} (fixFoodNutrition.js, ${new Date().toISOString().slice(0, 10)}); was ${old?.calories} kcal, P ${old?.protein} C ${old?.carbs} F ${old?.fats}`;

  await Food.updateOne({ _id: food._id }, {
    $set: {
      nutritionPer100g: n,
      tags: [...tags].sort(),
      'source.aiModel': MODEL,
      'dataQuality.flags': flags,
      'dataQuality.estimatedFields': [...estimated],
      'dataQuality.checksPassed': problems.length === 0,
      'dataQuality.reviewedAt': new Date(), // protects the fix from a seed re-import (importFoodSeed.js)
      'dataQuality.reviewNote': note,
    },
  }, { runValidators: true });
  writeLog({ action: 'fix', foodId, name: food.name, old, new: n });
  console.log('  ✔ Updated.');
  return { status: 'updated', foodId };
}

// ── add ─────────────────────────────────────────────────────────────────────
async function addOne(inputName) {
  console.log(`\n── "${inputName}"`);
  const lower = inputName.toLowerCase();
  const sameName = await Food.findOne({
    $or: [{ name: { $regex: `^${escapeRegex(inputName)}$`, $options: 'i' } }, { aliases: lower }],
  }).select('foodId name isActive dataQuality.status').lean();
  if (sameName) {
    console.log(`  Already in DB: ${sameName.foodId} "${sameName.name}" (${sameName.dataQuality?.status}${sameName.isActive ? '' : ', inactive'}).`);
    console.log(`  To correct its nutrition: node scripts/foodDb/fixFoodNutrition.js fix ${sameName.foodId}`);
    return { status: 'exists', name: inputName, foodId: sameName.foodId };
  }

  const raw = await askGpt(buildPrompt({ name: inputName }));
  const { doc, problems, notGeneric } = buildAiFood(raw, { name: inputName });

  // GPT may return a different canonical name that already exists.
  if (doc.name.toLowerCase() !== lower) {
    const same = await Food.findOne({ name: { $regex: `^${escapeRegex(doc.name)}$`, $options: 'i' } }).select('foodId name').lean();
    if (same) {
      console.log(`  GPT calls it "${doc.name}", which is already ${same.foodId}. Not created.`);
      return { status: 'exists', name: inputName, foodId: same.foodId };
    }
  }
  const best = M.rankFoods(await M.getIndex(), [doc.name, inputName], { limit: 1 })[0];
  const similar = best && best.score >= LINK_MIN_SCORE && C.proteinKey(best.food.name) === C.proteinKey(doc.name) ? best : null;

  // The user asked for this name explicitly: keep it as the name, GPT's name becomes an alias.
  if (doc.name.toLowerCase() !== lower) {
    doc.aliases = [...new Set([doc.name.toLowerCase(), ...doc.aliases])].filter((a) => a !== lower).slice(0, 15);
    doc.name = inputName.replace(/\s+/g, ' ').trim();
    doc.searchText = [...new Set(tokens([doc.name, ...doc.aliases].join(' ')))].join(' ');
  }
  doc.source.aiModel = MODEL;
  doc.source.primary = 'ai';
  doc.dataQuality.status = PENDING ? 'ai_pending' : 'estimated';
  doc.dataQuality.reviewNote = `Added by ${MODEL} via fixFoodNutrition.js`;

  const c = doc.classification;
  console.log(`  name: ${doc.name}${doc.aliases.length ? `   aliases: ${doc.aliases.join(', ')}` : ''}`);
  console.log(`  ${c.dietType} · ${c.category} · ${c.cuisine} · course ${c.course} · slots ${c.mealSlots.join('/') || '-'}`);
  console.log(`  serving: 1 ${doc.serving.defaultUnit} = ${doc.serving.defaultGrams} g   GI: ${doc.glycemicIndex ?? '-'}`);
  console.log(`  allergens: ${doc.allergens.join(', ') || '-'}   tags: ${doc.tags.join(', ') || '-'}`);
  if (doc.ingredients.length) console.log(`  ingredients: ${doc.ingredients.map((i) => `${i.name} ${i.gramsPerServing ?? '?'} g`).join(', ')}`);
  printTable(null, doc.nutritionPer100g);

  const blockers = [...problems];
  if (notGeneric) blockers.push('GPT says this is a branded/packaged product or personal recipe');
  if (similar) blockers.push(`very similar food exists: ${similar.food.foodId} "${similar.food.name}" (score ${r2(similar.score)})`);
  if (blockers.length) {
    console.log(`  ⚠ ${blockers.join('; ')}`);
    if (!FORCE) { console.log('  Not created. Use --force to create anyway.'); return { status: 'failed_checks', name: inputName }; }
  }

  const err = new Food({ ...doc, foodId: 'THF-A00000' }).validateSync();
  if (err) { console.log(`  ✖ Invalid document: ${err.message}`); return { status: 'invalid', name: inputName }; }
  if (!APPLY) return { status: 'dry_run', name: inputName };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const foodId = await nextAiFoodId();
      await Food.create({ ...doc, foodId });
      M.invalidateIndex();
      writeLog({ action: 'add', foodId, name: doc.name, new: doc.nutritionPer100g });
      console.log(`  ✔ Created ${foodId}.`);
      return { status: 'created', name: inputName, foodId };
    } catch (e) {
      if (e?.code !== 11000 || attempt === 2) throw e;
    }
  }
  return { status: 'invalid', name: inputName };
}

// ── main ────────────────────────────────────────────────────────────────────
async function main() {
  if (!['fix', 'add'].includes(MODE)) usage('First argument must be "fix" or "add".');
  const inputs = readInputs();
  if (!inputs.length) usage(MODE === 'fix' ? 'Give at least one foodId.' : 'Give at least one food name.');

  const useStaging = process.env.USE_STAGING_DB === 'true';
  const uri = useStaging ? process.env.MONGODB_URI_STAGING : process.env.MONGODB_URI;
  if (!uri) throw new Error('No Mongo URI resolved — check MONGODB_URI / MONGODB_URI_STAGING / USE_STAGING_DB in .env');
  await mongoose.connect(uri);
  const { host, name } = mongoose.connection;
  const provider = process.env.OPENAI_API_KEY?.trim() ? 'OpenAI' : 'OpenRouter';
  console.log(`>>> ${useStaging ? 'STAGING' : 'PRODUCTION'} database (${host}/${name})`);
  console.log(`>>> Model ${MODEL} via ${provider} · ${APPLY ? 'APPLY (writes)' : 'DRY RUN (nothing saved)'}`);

  const results = [];
  for (const input of inputs) {
    try {
      results.push(MODE === 'fix' ? await fixOne(input) : await addOne(input));
    } catch (err) {
      console.log(`  ✖ Error: ${err.message}`);
      results.push({ status: 'error', foodId: input, name: input });
    }
  }

  const count = results.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] || 0) + 1 }), {});
  console.log(`\nSummary: ${Object.entries(count).map(([k, v]) => `${v} ${k}`).join(', ')}`);
  if (!APPLY) console.log('Dry run: nothing was saved. Re-run with --apply to write.');
  else if (results.some((r) => ['updated', 'created'].includes(r.status))) {
    console.log(`Log: ${path.relative(process.cwd(), LOG_FILE)}. The running server picks up changes within 10 min (food index cache).`);
  }
}

main()
  .catch((err) => { console.error('\nFailed:', err.message); process.exitCode = 1; })
  .finally(async () => { await mongoose.disconnect().catch(() => {}); });
