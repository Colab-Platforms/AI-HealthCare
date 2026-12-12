// Last rewrite in vercel.json sends every unknown URL here, so search engines
// get a real HTTP 404 instead of the homepage with 200 (a "soft 404").
// Static files and listed app routes are matched before this rule.

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Page Not Found | TAKE.Health</title>
<meta name="description" content="This page is not on TAKE.Health." />
<meta name="robots" content="noindex,nofollow" />
<link rel="icon" type="image/webp" href="/fav-icons/take-logo.webp" />
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f8f7;color:#14221f}
  main{max-width:32rem;padding:2rem 1.25rem;text-align:center}
  h1{font-size:1.75rem;margin:0 0 .75rem}
  p{line-height:1.5;margin:0 0 1.5rem;color:#41524d}
  a{display:inline-block;padding:.75rem 1.5rem;border-radius:999px;background:#014343;color:#fff;text-decoration:none;font-weight:600}
</style>
</head>
<body>
<main>
<h1>Page not found</h1>
<p>That address is not a page on TAKE.Health.</p>
<a href="/">Go to the homepage</a>
</main>
</body>
</html>`;

module.exports = (req, res) => {
  res.statusCode = 404;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.end(req.method === 'HEAD' ? undefined : HTML);
};
