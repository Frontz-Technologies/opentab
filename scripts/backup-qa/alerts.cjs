const { appendFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { gunzipSync } = require("node:zlib");

createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const envelope =
    request.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body;
  if (envelope.includes('"value":"job failed"')) {
    appendFileSync(process.argv[2], "Backup job failure delivered\n");
  }
  response.writeHead(200).end("{}");
}).listen(3911, "127.0.0.1");
