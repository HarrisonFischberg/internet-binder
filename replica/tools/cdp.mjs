export function connect(wsUrl, defaultTimeout) {
  const ws = new WebSocket(wsUrl);
  const ready = new Promise((resolve) => { ws.onopen = resolve; });
  const pending = new Map();
  let id = 0;

  ws.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    if (error) request.reject(new Error(error.message));
    else request.resolve(result);
  };

  async function send(method, params = {}) {
    await ready;
    return new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression, timeout = defaultTimeout) {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }

  return { send, evaluate, close: () => ws.close() };
}
