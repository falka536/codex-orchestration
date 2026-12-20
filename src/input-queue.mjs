// One consumer owns readline input, including lines entered while an AI is running.
export function createInputQueue(terminal) {
  const queue = [];
  let waiting, closed = false, executing = false;
  terminal.on('line', value => {
    const entry = { value, execution: executing };
    if (waiting) { const resolve = waiting; waiting = null; resolve({ value, done: false }); }
    else queue.push(entry);
  });
  terminal.on('close', () => {
    closed = true;
    if (waiting) { waiting({ done: true }); waiting = null; }
  });
  return {
    setExecuting(value) { executing = value; },
    next() {
      if (queue.length) return Promise.resolve({ value: queue.shift().value, done: false });
      if (closed) return Promise.resolve({ done: true });
      return new Promise(resolve => { waiting = resolve; });
    },
    takeSteering() {
      const messages = queue.filter(entry => entry.execution).map(entry => entry.value);
      for (let i = queue.length - 1; i >= 0; i--) if (queue[i].execution) queue.splice(i, 1);
      return messages;
    }
  };
}
