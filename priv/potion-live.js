// The script of live pages (see "Live pages" in the README): it opens the
// page's WebSocket, shows what the server draws and sends the events.
(() => {
  const root = document.querySelector("[live-page]");
  if (!root) return;
  // `tree`: what the page shows, as the server keeps it (see LivePatch);
  // `shown`: the same as nodes, so that a change goes straight to its place.
  // `ready`: this connection has drawn the page, so what is clicked is its.
  // `sent`: for each event without an answer, what to do when it comes: called
  // before the drawing that answers it, and what that gives after it.
  let socket, key, tree, shown, texts = [], names = [], ready = false, sent = [], failed = 0, wait = 500;
  // The forms of which a change has no answer yet, and whether they changed
  // again.
  let changes = new Map();

  function whole(part) {
    if (typeof part === "string") return part;
    if (Array.isArray(part)) return part.map(whole);
    if (part.s) {
      texts[part.t] = part.s;
      names[part.t] = part.n;
    }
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

  // What a part of `tree` is on the page:
  //
  // - a text, `{start}`: its first node, if it has one;
  // - a list, `{items}`;
  // - a literal, `{name, start, slots, tags}`. A slot is a value between
  //   tags, `{end, part}`: the comment `end` follows what it shows. A tag has
  //   values in it: `{el, first, pieces}`, which is the first and its text
  //   around them. (A `<textarea>` with a value in it counts as a tag to its
  //   end.)
  const HTML = "http://www.w3.org/1999/xhtml", SVG = "http://www.w3.org/2000/svg", MATH = "http://www.w3.org/1998/Math/MathML";
  const ONLY_TEXT = /^(script|style|textarea|title)$/i;
  let literals = [];

  // Where the values of a literal go: `cuts` has each of its texts, cut where
  // the mark of a tag with values goes; `slots`, which values are slots.
  function literal(t) {
    if (literals[t]) return literals[t];
    const tags = [], slots = [], cuts = [];
    // The tag being read: its values, and its text since the last of them.
    let tag = null, quote = "", inside = "";
    const close = () => {
      if (tag.pieces.length) {
        tags.push({first: tag.first, pieces: [...tag.pieces, tag.text], only_text: inside !== ""});
        cuts[tag.at[0]].push(tag.at[1]);
      }
      tag = null;
      inside = "";
    };
    texts[t].forEach((text, i) => {
      cuts.push([]);
      for (let j = 0; j < text.length;) {
        let to = j + 1;
        if (inside) {
          const end = text.slice(j).search(new RegExp(`</${inside}`, "i"));
          to = end < 0 ? text.length : text.indexOf(">", j + end) + 1;
          tag.text += text.slice(j, to);
          if (end >= 0) close();
        } else if (tag) {
          const c = text[j];
          tag.text += c;
          if (quote) {
            if (c === quote) quote = "";
          } else if (c === '"' || c === "'") quote = c;
          else if (c === ">") {
            if (ONLY_TEXT.test(tag.name)) inside = tag.name;
            else close();
          }
        } else if (text.startsWith("<!--", j)) to = text.indexOf("-->", j) + 3;
        else {
          const name = text[j] === "<" && /^<([a-z][^\s\/>]*)/i.exec(text.slice(j, j + 100))?.[1];
          if (name) {
            to = j + 1 + name.length;
            tag = {name, at: [i, to], pieces: [], text: "<" + name};
          }
        }
        j = to;
      }
      if (i === texts[t].length - 1) return;
      if (!tag) return void slots.push(i);
      if (!tag.pieces.length) tag.first = i;
      tag.pieces.push(tag.text);
      tag.text = "";
    });
    return literals[t] = {tags, slots: new Set(slots), cuts: cuts.map((at, i) => {
      const text = texts[t][i];
      return [0, ...at].map((from, k) => text.slice(from, at[k]));
    })};
  }

  // Writes `value` as HTML, with a mark at each place that the parts need.
  function write(value, html, marks) {
    const mark = (of, name) => html.push(`<!--live-${marks.push([of, name]) - 1}-->`);
    if (Array.isArray(value)) return {items: value.map(v => write(v, html, marks))};
    if (typeof value === "string") {
      const part = {start: null};
      if (value) mark(part, "start");
      html.push(value);
      return part;
    }
    const {tags, slots, cuts} = literal(value.t);
    const part = {name: names[value.t], start: null, slots: {}, tags: tags.map(tag => ({...tag, el: null}))};
    let tag = 0;
    if (cuts[0].join("")) mark(part, "start");
    cuts.forEach((pieces, i) => {
      pieces.forEach((text, k) => {
        if (k > 0) html.push(` live-tag="${marks.push([part.tags[tag++], "el"]) - 1}"`);
        html.push(text);
      });
      if (i === value.v.length) return;
      if (!slots.has(i)) return void html.push(value.v[i]);
      const slot = part.slots[i] = {end: null, part: write(value.v[i], html, marks)};
      mark(slot, "end");
    });
    return part;
  }
  // The elements of an `<svg>` are read inside one.
  function parsed(html, space) {
    const made = document.createElement("template");
    const outer = space === SVG ? "svg" : space === MATH ? "math" : "";
    made.innerHTML = outer ? `<${outer}>${html}</${outer}>` : html;
    if (outer) made.content.firstChild.replaceWith(...made.content.firstChild.childNodes);
    return made.content;
  }
  // The nodes of `values`, and their parts.
  function build(values, space) {
    const html = [], marks = [], starts = [];
    const parts = values.map(v => write(v, html, marks));
    const nodes = document.importNode(parsed(html.join(""), space), true);
    for (const el of nodes.querySelectorAll("[live-tag]")) {
      marks[el.getAttribute("live-tag")][0].el = el;
      el.removeAttribute("live-tag");
    }
    const comments = document.createTreeWalker(nodes, 128);
    while (comments.nextNode()) {
      const node = comments.currentNode, n = /^live-(\d+)$/.exec(node.data)?.[1];
      if (!n) continue;
      const [of, name] = marks[n];
      of[name] = node;
      if (name === "start") starts.push(node);
      else node.data = "]";
    }
    parts.forEach(part => begin(part, nodes));
    starts.forEach(node => node.remove());
    return {nodes, parts};
  }
  // From the mark before a part to its first node, a child of `parent`. (The
  // `<tbody>` that a browser puts around rows is not one of theirs.)
  function begin(part, parent) {
    if (part.items) return part.items.forEach(item => begin(item, parent));
    if (part.start) {
      part.start = part.start.nextSibling;
      while (part.start && part.start.parentNode !== parent) part.start = part.start.firstChild;
    }
    for (const i in part.slots) begin(part.slots[i].part, part.slots[i].end.parentNode);
  }

  // The start tag as it is with `values`, and its attributes.
  function start_tag(tag, values) {
    return tag.pieces.map((text, i) => i ? values[tag.first + i - 1] + text : text).join("");
  }
  const ATTRIBUTE = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  function start_attributes(tag, values) {
    const html = start_tag(tag, values);
    // (The browser reads what is more than names and texts.)
    if (tag.only_text || html.includes("&") || tag.el.namespaceURI !== HTML) return [...parsed(html, tag.el.namespaceURI).firstChild.attributes];
    const all = [];
    ATTRIBUTE.lastIndex = /^<[^\s\/>]+/.exec(html)[0].length;
    for (let m; m = ATTRIBUTE.exec(html);) all.push({name: m[1].toLowerCase(), value: m[2] ?? m[3] ?? m[4] ?? ""});
    return all;
  }
  function change_tag(tag, values, now) {
    attributes(tag.el, now);
    if (!tag.only_text) return;
    const {textContent} = parsed(start_tag(tag, values), tag.el.namespaceURI).firstChild;
    if (tag.el.textContent !== textContent) tag.el.textContent = textContent;
  }
  function space_in(el) {
    return el && el.localName !== "foreignObject" ? el.namespaceURI : "";
  }

  // The `id` of an element (`form.id` may be its input of that name).
  const id_of = node => node.nodeType === 1 && node.getAttribute("id") || "";

  // Puts `nodes` before `end`. Rows go in a `<tbody>`, as in a page's text.
  function put(nodes, end) {
    if (end.parentNode.nodeName === "TABLE" && [...nodes.children].some(c => c.nodeName === "TR")) {
      const body = document.createElement("tbody");
      end.replaceWith(body);
      body.append(end);
    }
    end.before(nodes);
  }

  // The first node of a part, if it shows anything.
  function first(part) {
    if (part.items) {
      for (const item of part.items) {
        const node = first(item);
        if (node) return node;
      }
      return null;
    }
    const slot = part.slots?.[0];
    return part.start ?? (slot ? first(slot.part) ?? slot.end : null);
  }

  // Shows `values`, the new ones, in place of `parts`, which are before `end`.
  // What is alike in both stays the element it was.
  function replace(parts, values, end) {
    const from = first({items: parts});
    if (from && from.parentNode !== end.parentNode) throw new Error("changed by others");
    const now = build(values, space_in(end.parentElement));
    if (!from) put(now.nodes, end);
    else if (!now.nodes.firstChild) for (let at = from; at !== end;) at = remove(at);
    else {
      const stayed = new Map();
      morph(end.parentNode, from, end, now.nodes, stayed);
      settle({items: now.parts}, stayed);
    }
    return now.parts;
  }
  // The nodes of `part` are those that stayed on the page, where one did.
  function settle(part, stayed) {
    if (part.items) return part.items.forEach(item => settle(item, stayed));
    part.start = stayed.get(part.start) ?? part.start;
    for (const tag of part.tags ?? []) tag.el = stayed.get(tag.el) ?? tag.el;
    for (const i in part.slots) {
      const slot = part.slots[i];
      slot.end = stayed.get(slot.end) ?? slot.end;
      settle(slot.part, stayed);
    }
  }

  // The tags of `part` in which `change`, a map by position, has values.
  function changed_tags(part, change) {
    return part.tags.filter(({first, pieces}) => {
      for (let i = first; i < first + pieces.length - 1; i++) if (i in change) return true;
      return false;
    });
  }
  function is_other(el, now) {
    const id = id_of(el);
    return id !== "" && !now.some(({name, value}) => name === "id" && value === id);
  }
  // Whether `change` gives an element another `id`: then it is another one,
  // and what the visitor typed in it is not kept, or moves with its `id`.
  function renames(part, change, now, inside) {
    if (!change.d) return false;
    return changed_tags(part, change.d).some(tag => is_other(tag.el, start_attributes(tag, now.v)))
      || inside && Object.keys(change.d).some(i => part.slots[i] && renames(part.slots[i].part, change.d[i], now.v[i], true));
  }

  // Shows `change`, which made `now` of what `part` shows. `end` is the node
  // after it.
  function show(part, change, now, end) {
    if (change === 0) return part;
    if (change.d && !renames(part, change, now)) {
      for (const tag of changed_tags(part, change.d)) if (!tag.el.closest("[live-ignore]")) {
        change_tag(tag, now.v, start_attributes(tag, now.v));
      }
      for (const i in change.d) {
        const slot = part.slots[i];
        if (slot && !slot.end.parentElement?.closest("[live-ignore]")) slot.part = show(slot.part, change.d[i], now.v[i], slot.end);
      }
      return part;
    }
    if (change.k) {
      const [start, after, items] = change.k;
      const old = part.items.length - start - after;
      const next = i => first({items: part.items.slice(i)}) ?? end;
      if (old === items.length && !items.some((x, i) => renames(part.items[start + i], x, now[start + i], true))) {
        items.forEach((x, i) => {
          if (x !== 0) part.items[start + i] = show(part.items[start + i], x, now[start + i], next(start + i + 1));
        });
      } else {
        const values = now.slice(start, start + items.length);
        part.items.splice(start, old, ...replace(part.items.slice(start, start + old), values, next(start + old)));
      }
      return part;
    }
    return replace([part], [now], end)[0];
  }

  // The parts of the page's first HTML, by the marks in it (see LiveMarks).
  // Which tags and slots they are is known once their literals are.
  function marked() {
    const all = document.createTreeWalker(root, 129), marks = [], open = [];
    let page = null;
    const item = (mark, name) => {
      const part = {name, start: mark, slots: [], tags: []};
      open.at(-1).items.push(part);
      marks.push(mark);
      return part;
    };
    while (all.nextNode()) {
      const node = all.currentNode, slot = open.at(-1);
      if (node.nodeType === 1) {
        if (node.hasAttribute("live-tag")) slot.items.at(-1).tags.push({el: node});
        continue;
      }
      const [, mark, name] = /^([\[,\]])([0-9a-z]*)$/.exec(node.data) ?? [];
      if (mark === "[") {
        open.push({items: []});
        item(node, name);
      } else if (mark === ",") item(node, name);
      else if (mark === "]") {
        open.pop();
        const done = {end: node, part: {items: slot.items}};
        if (open.length) open.at(-1).items.at(-1).slots.push(done);
        else page = done;
        for (const part of slot.items) part.start = begins(part.start, node);
      }
    }
    marks.forEach(mark => mark.remove());
    return page;
  }
  // The first node of the item after `mark`, in a slot that ends with `end`.
  function begins(mark, end) {
    const is = (node, what) => node?.nodeType === 8 && node.data[0] === what;
    let node = mark.nextSibling;
    while (is(node, "[")) node = node.nextSibling;
    if (node === end || is(node, ",")) return null;
    while (node && node.parentNode !== end.parentNode) node = node.firstChild;
    return node;
  }

  // Shows `value` where `part` is, of another connection or of the first
  // HTML, and gives its part. `null`: an element has another `id` now, so the
  // list that it is in is to be shown anew.
  function fit(part, value, end) {
    if (Array.isArray(value)) {
      if (part.items?.length !== value.length) return {items: replace([part], value, end)};
      const items = [...part.items];
      for (let i = items.length - 1, after = end; i >= 0; i--) {
        items[i] = fit(items[i], value[i], after);
        if (!items[i]) return {items: replace(part.items, value, end)};
        after = first(items[i]) ?? after;
      }
      return {items};
    }
    if (part.items?.length === 1) part = part.items[0];
    if (typeof value === "string") {
      if (!part.name && !part.items && is_text(part.start, value, end)) return {start: part.start};
      return replace([part], [value], end)[0];
    }
    const {tags, slots, cuts} = literal(value.t), there = Object.values(part.slots ?? {});
    if (part.items || part.name !== names[value.t] || part.tags.length !== tags.length || there.length !== slots.size) return replace([part], [value], end)[0];
    const now = {name: part.name, start: cuts[0].join("") ? part.start : null, slots: {}, tags: tags.map((tag, i) => ({...tag, el: part.tags[i].el}))};
    const change = now.tags.filter(tag => !left_alone(tag.el)).map(tag => [tag, start_attributes(tag, value.v)]);
    if (change.some(([tag, attributes]) => is_other(tag.el, attributes))) return null;
    for (const [tag, attributes] of change) change_tag(tag, value.v, attributes);
    let i = 0;
    for (const n of slots) {
      const slot = there[i++];
      // (What is in it is not looked at again.)
      if (left_alone(slot.end.parentElement)) slot.part = {start: null, slots: {}, tags: []};
      else slot.part = fit(slot.part, value.v[n], slot.end);
      if (!slot.part) return null;
      now.slots[n] = slot;
    }
    return now;
  }
  // Whether the page has a `live-ignore`, when a connection joins.
  let ignores = false;
  const left_alone = el => ignores && el.closest("[live-ignore]") !== null;
  // Whether `value` is what is shown from `node` up to `end`, or is now.
  function is_text(node, value, end) {
    if (!value || !node) return !value && !node;
    if (/[<&\r]/.test(value)) {
      let html = "";
      for (; node && node !== end; node = node.nextSibling) {
        html += node.nodeType === 1 ? node.outerHTML : node.nodeType === 8 ? `<!--${node.data}-->` : node.data.replace(/[&<>]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;"})[c]);
      }
      return html === value;
    }
    if (node.nodeType !== 3 || node.nextSibling !== end) return false;
    if (node.data !== value) node.data = value;
    return true;
  }

  // The page as a new connection has it: on what is there already, if that
  // can be, or else as `draw` does.
  function join() {
    shown ??= marked();
    ignores = root.querySelector("[live-ignore]") !== null;
    const part = shown && fit(shown.part, tree, shown.end);
    if (part) shown.part = part;
    else draw();
  }

  // Makes the page anew and puts it over the one that is there: the first
  // HTML has no marks, or something else changed the nodes that a change is
  // for.
  function draw() {
    const {nodes, parts: [part]} = build([tree], "");
    shown = {end: document.createComment("]"), part};
    nodes.append(shown.end);
    const stayed = new Map();
    morph(root, root.firstChild, null, nodes, stayed);
    shown.end = stayed.get(shown.end) ?? shown.end;
    settle(part, stayed);
  }

  // Makes the children of `from`, those from `at` up to `end`, the ones of
  // `to`: changes the elements that differ and leaves the others as they are.
  // One with an `id` is found by it. `stayed` gets which is which.
  function morph(from, at, end, to, stayed) {
    const named = new Map();
    for (let c = at; c !== end; c = c.nextSibling) if (id_of(c)) named.set(id_of(c), c);
    for (const n of [...to.childNodes]) {
      const id = id_of(n);
      let old = id && named.get(id);
      if (old && old.nodeName !== n.nodeName) old = null;
      if (!old && at !== end && at.nodeType === n.nodeType && at.nodeName === n.nodeName && !id_of(at) && !id) old = at;
      if (!old) {
        from.insertBefore(n, at);
        continue;
      }
      stayed.set(n, old);
      if (old === at) at = at.nextSibling;
      else {
        // One that left makes room, so that those that stay are not moved.
        while (at !== end && at !== old && id_of(at) && !to.querySelector("#" + CSS.escape(id_of(at)))) at = remove(at);
        if (old === at) at = at.nextSibling;
        else from.insertBefore(old, at);
      }
      if (n.nodeType !== 1) {
        if (old.nodeValue !== n.nodeValue) old.nodeValue = n.nodeValue;
      } else if (!old.hasAttribute("live-ignore")) {
        attributes(old, [...n.attributes]);
        morph(old, old.firstChild, null, n, stayed);
      }
    }
    while (at !== end) at = remove(at);
  }
  function remove(node) {
    const next = node.nextSibling;
    node.remove();
    return next;
  }
  function attributes(old, now) {
    for (const name of old.getAttributeNames()) if (!now.some(n => n.name === name)) {
      old.removeAttribute(name);
      property(old, name, null);
    }
    for (const {name, value} of now) if (old.getAttribute(name) !== value) {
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
      names = [];
      literals = [];
      sent = [];
      changes = new Map();
    };
    mine.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.k) key = m.k;
      // What was edited since can be told only before the drawing.
      const then = sent.splice(0, m.a ?? 0).map(answered => answered?.());
      if (m.p !== undefined) {
        const joins = !tree;
        tree = joins ? whole(m.p) : patch(tree, m.p);
        try {
          if (joins) join();
          else if (shown) shown.part = show(shown.part, m.p, tree, shown.end);
          else draw();
        } catch {
          draw();
        }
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
