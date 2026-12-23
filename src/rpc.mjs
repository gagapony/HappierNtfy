export function createLineReader(stream) {
  const handlers = [];
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    while (true) {
      const idx = buffer.indexOf("\n");
      if (idx < 0) break;
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (!line.trim()) continue;
      for (const handler of handlers) handler(line);
    }
  });
  return {
    onLine(handler) {
      handlers.push(handler);
    }
  };
}

export function writeJsonLine(stream, obj) {
  stream.write(JSON.stringify(obj) + "\n");
}
