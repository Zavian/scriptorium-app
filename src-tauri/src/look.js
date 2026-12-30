// Runs before every page. Keeps the last things that went wrong, for look_at_app (look.rs).
(() => {
  const log = [];
  const add = (kind, ...said) => {
    const text = said.map((one) => (one instanceof Error ? one.stack || String(one) : typeof one === 'string' ? one : JSON.stringify(one) ?? String(one))).join(' ');
    log.push({ at: new Date().toLocaleTimeString('en-GB'), kind, text: text.slice(0, 2000) });
    if (log.length > 100) log.shift();
  };
  const safely = (...all) => { try { add(...all); } catch { /* something that cannot be written down */ } };
  for (const kind of ['error', 'warn']) {
    const say = console[kind].bind(console);
    console[kind] = (...said) => { safely(kind, ...said); say(...said); };
  }
  addEventListener('error', (event) => safely('error', event.error ?? event.message ?? `${event.target?.src || event.target?.href} did not load`), true);
  addEventListener('unhandledrejection', (event) => safely('error', event.reason));
  const real = window.fetch;
  window.fetch = async (...asked) => {
    const what = asked[0]?.url ?? String(asked[0]);
    try {
      const reply = await real(...asked);
      if (!reply.ok) safely('request', `${reply.status} ${what}`);
      return reply;
    } catch (error) {
      safely('request', `${error.message} ${what}`);
      throw error;
    }
  };
  Object.defineProperty(window, '__log', { value: log });
})();
