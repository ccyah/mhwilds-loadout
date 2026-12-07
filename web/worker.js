// Runs the WebAssembly solver off the main thread.
importScripts("wasm_exec.js?v=__BUILD__");

onmessage = async (e) => {
  const m = e.data;
  if (m.type === "init") {
    try {
      const go = new Go();
      const inst = await WebAssembly.instantiate(m.module, go.importObject);
      go.run(inst);
      const err = self.mhwInit(JSON.parse(m.data));
      if (err) throw new Error(err.error);
      postMessage({ type: "ready" });
    } catch (err) {
      postMessage({ type: "error", error: String(err.message || err) });
    }
  } else if (m.type === "solve") {
    const id = m.id;
    const result = self.mhwSolve(m.req, (done, total) => postMessage({ type: "progress", id, done, total }));
    postMessage({ type: "result", id, result });
  }
};
