/* TAKE app release notes, newest first. Taken from the App Store version history.
   To add a release: put a new object at the TOP of this list. Each group is optional;
   use "new" for new features, "improved" for changes to existing ones, "fixed" for fixes.
   1.0.1 (29 Sept 2026) is left out: the store lists it without notes. */
const RELEASES = [
  {
    version: "1.0.10",
    date: "2026-11-25",
    title: "Health Vault and trends",
    groups: {
      new: [
        "Health Vault: keep your reports and health records in one place.",
        "Nutrition trends, so you can see how your eating changes over time.",
        "Trends on Home.",
        "Push notifications.",
      ],
      fixed: ["Bug fixes for a more reliable experience."],
    },
  },
  {
    version: "1.0.8",
    date: "2026-11-07",
    title: "Health Vault and trends",
    groups: {
      new: [
        "Health Vault: keep your reports and health records in one place.",
        "Nutrition trends, so you can see how your eating changes over time.",
        "Trends on Home.",
        "Push notifications.",
      ],
      fixed: ["Bug fixes for a more reliable experience."],
    },
  },
  {
    version: "1.0.7",
    date: "2026-10-30",
    title: "Faster and more stable",
    groups: {
      improved: [
        "The app opens faster and more reliably.",
        "More reliable tracking and sign-in.",
        "A smoother experience, with general polish across the app.",
      ],
      fixed: ["Bug fixes and performance improvements."],
    },
  },
  {
    version: "1.0.6",
    date: "2026-10-21",
    title: "Home follows your day",
    groups: {
      improved: [
        "Home now follows the day you pick: score, sleep, activity and meals all change with it.",
        "Tap the score ring to open that day's breakdown.",
        "Steps on Home now match the Fitness screen.",
        "The WHOOP sync status now sits under the greeting.",
      ],
    },
  },
  {
    version: "1.0.5",
    date: "2026-10-16",
    title: "Vitals, WHOOP and sleep stages",
    groups: {
      new: [
        "Detailed vitals with trends: heart rate, HRV, resting heart rate, SpO2, skin temperature and steps.",
        "A calendar on Home, Nutrition and Sleep.",
        "Meal plans that start from your diet preference.",
      ],
      improved: [
        "Better WHOOP support: recovery score and trend, and vitals sync.",
        "A richer sleep view with sleep stages.",
        "Coach replies now appear as they are written.",
        "More reliable notifications.",
      ],
      fixed: ["Performance fixes."],
    },
  },
  {
    version: "1.0.4",
    date: "2026-10-06",
    title: "Smoother screens, better sync",
    groups: {
      new: ["Add your city to your profile.", "See how many days are left on your subscription."],
      improved: [
        "Refreshed screen transitions and animations.",
        "Better Apple Health sync for steps, heart rate and sleep.",
        "Better sleep and recovery insights.",
      ],
      fixed: ["Bug fixes."],
    },
  },
  {
    version: "1.0.3",
    date: "2026-10-04",
    title: "Your everyday health companion",
    groups: {
      new: [
        "A daily score that brings your nutrition, fitness, sleep and recovery together.",
        "Nutrition tracking.",
        "Recovery and sleep insights.",
        "Lab reports read and explained in plain language.",
        "Daily and weekly trends.",
      ],
    },
  },
  {
    version: "1.0.2",
    date: "2026-10-02",
    title: "First release",
    groups: {
      new: [
        "Track meals, sleep, activity and recovery in one place.",
        "Connect Apple Health.",
        "One score for your day.",
      ],
    },
  },
];

export default RELEASES;
