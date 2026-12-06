// Tiny static server for headless tests (secure context = localhost).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
export function serve(root, port = 0) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".mp4": "video/mp4", ".json": "application/json" };
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url.startsWith("/upload/")) {
      const name = path.join(root, "uploads", path.basename(req.url));
      fs.mkdirSync(path.dirname(name), { recursive: true });
      const out = fs.createWriteStream(name, { flags: /\.(raw|f32)$/.test(name) ? "a" : "w" }); // raw streams arrive in chunks; everything else is replaced
      req.pipe(out); req.on("end", () => { res.writeHead(200); res.end("ok"); });
      return;
    }
    const url = decodeURIComponent((req.url || "/").split("?")[0]);
    const file = path.join(root, url === "/" ? "/index.html" : url);
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    const size = fs.statSync(file).size;
    const headers = { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Accept-Ranges": "bytes", "Access-Control-Allow-Origin": "*" };
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      let start = m && m[1] ? +m[1] : 0, end = m && m[2] ? +m[2] : size - 1;
      if (m && !m[1] && m[2]) { start = size - +m[2]; end = size - 1; }
      end = Math.min(end, size - 1);
      res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
      fs.createReadStream(file, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { ...headers, "Content-Length": size });
      fs.createReadStream(file).pipe(res);
    }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}
