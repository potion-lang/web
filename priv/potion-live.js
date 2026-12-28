// The script of live pages (see "Live pages" in the README): it opens the
// page's WebSocket, shows what the server draws and sends the events.
(() => {
  const root = document.querySelector("[live-page]");
  if (!root) return;
  // `tree`: what the page shows, as the server keeps it (see LivePatch).
  // `ready`: this connection has drawn the page, so what is clicked is its.
  // `sent`: for each event without an answer, what to do when it comes: called
  // before the drawing that answers it, and what that gives after it.
  let socket, key, tree, texts = [], ready = false, sent = [], failed = 0, wait = 500;
  // The forms of which a change has no answer yet, and whether they changed
  // again.
  let changes = new Map();

  function whole(part) {
    if (typeof part === "string") return part;
    if (Array.isArray(part)) return part.map(whole);
    if (part.s) texts[part.t] = part.s;
    return {t: part.t, v: part.v.map(whole)};
  }
  function patch(old, change) {
    if (change === 0) return old;
    if (change.d) {
      for (const i in change.d) old.v[i] = patch(old.v[i], change.d[i]);
      return old;
    }
    if (change.k) {
      const [start, end, items] = change.k;
      const between = items.map((x, i) => x === 0 || x.d || x.k ? patch(old[start + i], x) : whole(x));
      return [...old.slice(0, start), ...between, ...old.slice(old.length - end)];
    }
    return whole(change);
  }
  function write(part, out) {
    if (typeof part === "string") out.push(part);
    else if (Array.isArray(part)) part.forEach(x => write(x, out));
    else texts[part.t].forEach((text, i) => {
      out.push(text);
      if (i < part.v.length) write(part.v[i], out);
    });
    return out;
  }

  // Makes the children of `from` those of `to`: changes the elements that
  // differ and leaves the others as they are. One with an `id` is found by it.
  function morph(from, to) {
    const named = new Map();
    for (const c of from.children) if (c.id) named.set(c.id, c);
    let at = from.firstChild;
    for (const n of [...to.childNodes]) {
      let old = n.id && named.get(n.id);
      if (old && old.nodeName !== n.nodeName) old = null;
      if (!old && at && at.nodeType === n.nodeType && at.nodeName === n.nodeName && !at.id && !n.id) old = at;
      if (!old) {
        from.insertBefore(n, at);
        continue;
      }
      if (old === at) at = at.nextSibling;
      else {
        // One that left makes room, so that those that stay are not moved.
        while (at && at !== old && at.id && !to.querySelector("#" + CSS.escape(at.id))) at = remove(at);
        if (old === at) at = at.nextSibling;
        else from.insertBefore(old, at);
      }
      if (n.nodeType !== 1) {
        if (old.nodeValue !== n.nodeValue) old.nodeValue = n.nodeValue;
      } else if (!old.hasAttribute("live-ignore")) {
        attributes(old, n);
        morph(old, n);
      }
    }
    while (at) at = remove(at);
  }
  function remove(node) {
    const next = node.nextSibling;
    node.remove();
    return next;
  }
  function attributes(old, n) {
    for (const {name} of [...old.attributes]) if (!n.hasAttribute(name)) {
      old.removeAttribute(name);
      property(old, name, null);
    }
    for (const {name, value} of n.attributes) if (old.getAttribute(name) !== value) {
      old.setAttribute(name, value);
      property(old, name, value);
    }
  }
  // An input shows its property, not its attribute. What is being typed
  // stays.
  function property(el, name, value) {
    if (name === "checked" && "checked" in el) el.checked = value !== null;
    else if (name === "selected" && "selected" in el) el.selected = value !== null;
    else if (name === "value" && "value" in el && el !== document.activeElement) el.value = value ?? "";
  }

  function connect() {
    const url = new URL(location.href);
    url.protocol = url.protocol.replace("http", "ws");
    url.hash = "";
    const mine = new WebSocket(url, key ? ["potion-live", "key." + key] : ["potion-live"]);
    let opened = false;
    socket = mine;
    mine.onopen = () => {
      opened = true;
      failed = 0;
      tree = null;
      texts = [];
      sent = [];
      changes = new Map();
    };
    mine.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.k) key = m.k;
      // What was edited since can be told only before the drawing.
      const then = sent.splice(0, m.a ?? 0).map(answered => answered?.());
      if (m.p !== undefined) {
        tree = tree ? patch(tree, m.p) : whole(m.p);
        const to = document.createElement("template");
        to.innerHTML = write(tree, []).join("");
        morph(root, to.content);
        if (!ready) {
          ready = true;
          wait = 500;
          root.removeAttribute("live-lost");
        }
      }
      then.forEach(f => f?.());
    };
    mine.onclose = () => {
      ready = false;
      root.setAttribute("live-lost", "");
      if (!opened) failed++;
      const again = () => setTimeout(connect, wait * (1 + Math.random()));
      if (failed >= 3) moved().then(gone => gone ? location.reload() : again());
      else again();
      wait = Math.min(wait * 1.5, 5000);
    };
  }
  // Whether the address gives this page no more, as after a logout: then
  // the visitor sees what it gives now.
  async function moved() {
    try {
      const r = await fetch(location.href, {headers: {accept: "text/html"}});
      return r.redirected || (r.status >= 400 && r.status < 500 && r.status !== 429 && r.status !== 408);
    } catch {
      return false;
    }
  }

  function send(id, fields, answered) {
    sent.push(answered);
    socket.send(JSON.stringify(fields ? {e: id, f: fields} : {e: id}));
  }
  const open = () => ready && socket.readyState === 1;
  function read(form, by) {
    const fields = {};
    for (const [name, value] of new FormData(form, by)) if (typeof value === "string") (fields[name] ??= []).push(value);
    return fields;
  }
  // One at a time: of what is typed while the server answers, the last.
  function changed(form) {
    if (!open() || !form.hasAttribute("live-change")) return;
    if (changes.has(form)) return void changes.set(form, true);
    changes.set(form, false);
    send(form.getAttribute("live-change"), read(form), () => () => {
      const again = changes.get(form);
      changes.delete(form);
      if (again && form.isConnected) changed(form);
    });
  }
  // A form that was sent then shows what `render` says, unless it was
  // edited since.
  function submitted(form, by) {
    const before = JSON.stringify(read(form));
    send(form.getAttribute("live-submit"), read(form, by), () => {
      const same = JSON.stringify(read(form)) === before;
      return () => same && form.reset();
    });
  }

  root.addEventListener("click", e => {
    const el = e.target.closest("[live-click]");
    if (!el || !root.contains(el)) return;
    e.preventDefault();
    if (open() && !el.disabled) send(el.getAttribute("live-click"));
  });
  root.addEventListener("submit", e => {
    const form = e.target;
    if (!form.hasAttribute("live-submit")) return;
    e.preventDefault();
    if (open()) submitted(form, e.submitter);
  });
  root.addEventListener("input", e => {
    if (e.target.form) changed(e.target.form);
  });
  connect();
})();
