// Static Korean fixtures only. No user data, form handling, or outbound traffic.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
const routes = new Map([["/", "index.html"], ["/east", "east.html"], ["/styles.css","styles.css"]]);
const port = Number(process.env.PORT || 8765);
createServer((req, res) => {
  const path = routes.get(req.url);
  if (!path || req.method !== "GET") return res.writeHead(404).end();
  res.writeHead(200, {
    "content-type": (path.endsWith(".css") ? "text/css" : "text/html") + "; charset=utf-8",
    "cache-control": "no-store", "referrer-policy": "no-referrer",
  });
  res.end(readFileSync(new URL(path, import.meta.url)));
}).listen(port,"127.0.0.1",() => console.log("GPT for Safari fixtures http://127.0.0.1:" + port + "/"));
