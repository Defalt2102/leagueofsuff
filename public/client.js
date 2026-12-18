// Shared WebSocket client for the dashboard and the overlay.
window.SuffClient = function connect(party, { onState, onEvent, onStatus }) {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  let ws;
  let backoff = 500;
  let closed = false;

  function open() {
    ws = new WebSocket(url);
    ws.onopen = () => {
      backoff = 500;
      onStatus && onStatus(true);
      ws.send(JSON.stringify({ type: 'hello', role: 'viewer', party }));
    };
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.type === 'state') onState && onState(msg.state);
      if (msg.type === 'event') onEvent && onEvent(msg.entry);
    };
    ws.onclose = () => {
      onStatus && onStatus(false);
      if (!closed) setTimeout(open, backoff);
      backoff = Math.min(backoff * 2, 8000);
    };
  }
  open();

  return {
    send: (msg) => ws && ws.readyState === 1 && ws.send(JSON.stringify(msg)),
    close: () => { closed = true; ws.close(); }
  };
};

window.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Short "ding" for drink calls; WebAudio, no asset needed.
window.ding = function ding(big) {
  try {
    const ctx = (window._ac ||= new AudioContext());
    const notes = big ? [523, 659, 784, 1047] : [660, 880];
    notes.forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = f;
      const t = ctx.currentTime + i * 0.11;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.4);
    });
  } catch { /* audio blocked until user interacts */ }
};
