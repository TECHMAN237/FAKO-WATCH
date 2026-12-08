/* Fako Watch – tiny UI runtime (templates + state + DOM patching). No dependencies. */
(function () {
  'use strict';
  var registry = {};
  var instances = {};
  var mountEl = null;
  var rootName = null;
  var pending = false;

  function DCLogic(props) { this.props = props || {}; this.state = {}; }
  DCLogic.prototype.setState = function (patch) {
    var u = typeof patch === 'function' ? patch(this.state, this.props) : patch;
    this.state = Object.assign({}, this.state, u);
    schedule();
  };
  DCLogic.prototype.forceUpdate = function () { schedule(); };
  DCLogic.prototype.renderVals = function () { return {}; };
  window.DCLogic = DCLogic;

  function parse(html) {
    html = html.replace(/<sc-(for|if)\b/g, '<template data-sc="$1"').replace(/<\/sc-(for|if)>/g, '</template>');
    var t = document.createElement('template');
    t.innerHTML = html;
    return t.content;
  }

  window.__dcRegister = function (name, html, cls) { registry[name] = { tpl: parse(html), cls: cls }; };

  var HOLE = /\{\{\s*([^}]+?)\s*\}\}/g;
  var WHOLE = /^\s*\{\{\s*([^}]+?)\s*\}\}\s*$/;

  function lookup(expr, scope) {
    expr = expr.trim();
    if (expr === 'true') return true;
    if (expr === 'false') return false;
    if (expr === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(expr)) return Number(expr);
    if (/^(['"]).*\1$/.test(expr)) return expr.slice(1, -1);
    var parts = expr.split('.');
    var v = scope;
    for (var i = 0; i < parts.length; i++) {
      if (v == null) return undefined;
      v = v[parts[i]];
    }
    return v;
  }
  function interp(str, scope) {
    return str.replace(HOLE, function (_, e) { var v = lookup(e, scope); return v == null ? '' : String(v); });
  }
  function extend(scope, extra) { var s = Object.create(scope); for (var k in extra) s[k] = extra[k]; return s; }
  function camel(n) { return n.replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); }); }

  function getInstance(key, name, props) {
    var inst = instances[key];
    if (!inst || inst.__name !== name) {
      inst = new registry[name].cls(props);
      inst.__name = name;
      instances[key] = inst;
    }
    inst.props = props;
    return inst;
  }

  function eventName(attr, tag) {
    var n = attr.slice(2);
    if (n === 'change' && (tag === 'input' || tag === 'textarea')) return 'input';
    return n;
  }

  function renderNodes(nodes, scope, key) {
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var k = key + '.' + i;
      if (n.nodeType === 3) { out.push({ text: interp(n.data, scope) }); continue; }
      if (n.nodeType !== 1) continue;
      var tag = n.localName;
      if (tag === 'template' && n.getAttribute('data-sc') === 'for') {
        var list = lookup((n.getAttribute('list') || '').replace(/[{}]/g, ''), scope) || [];
        var as = n.getAttribute('as') || 'item';
        for (var j = 0; j < list.length; j++) {
          var extra = { $index: j }; extra[as] = list[j];
          out.push.apply(out, renderNodes(n.content.childNodes, extend(scope, extra), k + 'f' + j));
        }
        continue;
      }
      if (tag === 'template' && n.getAttribute('data-sc') === 'if') {
        if (lookup((n.getAttribute('value') || '').replace(/[{}]/g, ''), scope)) out.push.apply(out, renderNodes(n.content.childNodes, scope, k + 'i'));
        continue;
      }
      if (tag === 'dc-import') {
        var name = n.getAttribute('name');
        var props = {};
        for (var a = 0; a < n.attributes.length; a++) {
          var at = n.attributes[a];
          if (at.name === 'name' || at.name.indexOf('hint-') === 0) continue;
          var m = at.value.match(WHOLE);
          props[camel(at.name)] = m ? lookup(m[1], scope) : interp(at.value, scope);
        }
        if (!registry[name]) continue;
        var inst = getInstance(k + name, name, props);
        out.push.apply(out, renderNodes(registry[name].tpl.childNodes, inst.renderVals() || {}, k + name));
        continue;
      }
      var v = { tag: tag, ns: n.namespaceURI, attrs: {}, events: {}, props: {}, children: null };
      for (var b = 0; b < n.attributes.length; b++) {
        var att = n.attributes[b];
        var an = att.name;
        if (an.indexOf('hint-') === 0) continue;
        var whole = att.value.match(WHOLE);
        if (an.indexOf('on') === 0 && whole) {
          var fn = lookup(whole[1], scope);
          if (typeof fn === 'function') v.events[eventName(an, tag)] = fn;
          continue;
        }
        var val = whole ? lookup(whole[1], scope) : interp(att.value, scope);
        if (an === 'value' && (tag === 'input' || tag === 'textarea' || tag === 'select')) { v.props.value = val == null ? '' : String(val); continue; }
        if (an.indexOf('aria-') === 0) { v.attrs[an] = String(val); continue; }
        if (val === false || val == null) continue;
        v.attrs[an] = val === true ? '' : String(val);
      }
      var src = tag === 'template' ? n.content.childNodes : n.childNodes;
      v.children = renderNodes(src, scope, k);
      out.push(v);
    }
    return out;
  }

  function bind(el, events) {
    el.__ev = events;
    el.__bound = el.__bound || {};
    Object.keys(events).forEach(function (t) {
      if (el.__bound[t]) return;
      el.__bound[t] = true;
      el.addEventListener(t, function (e) { var h = el.__ev && el.__ev[t]; if (h) h(e); });
    });
  }

  function create(v) {
    if (v.text !== undefined) return document.createTextNode(v.text);
    var el = v.ns && v.ns !== 'http://www.w3.org/1999/xhtml' ? document.createElementNS(v.ns, v.tag) : document.createElement(v.tag);
    Object.keys(v.attrs).forEach(function (a) { el.setAttribute(a, v.attrs[a]); });
    bind(el, v.events);
    v.children.forEach(function (c) { el.appendChild(create(c)); });
    // Set the value after the children exist, so a <select> can pick one of its <option>s.
    if ('value' in v.props) { el.value = v.props.value; if (v.tag === 'input') el.setAttribute('value', v.props.value); }
    return el;
  }

  function same(dom, v) {
    if (v.text !== undefined) return dom.nodeType === 3;
    return dom.nodeType === 1 && dom.localName === v.tag && (dom.namespaceURI || '') === (v.ns || '');
  }

  function update(el, v) {
    if (v.text !== undefined) { if (el.data !== v.text) el.data = v.text; return; }
    var cur = el.attributes;
    for (var i = cur.length - 1; i >= 0; i--) {
      var n = cur[i].name;
      if (!(n in v.attrs) && !(n === 'value' && 'value' in v.props)) el.removeAttribute(n);
    }
    Object.keys(v.attrs).forEach(function (a) { if (el.getAttribute(a) !== v.attrs[a]) el.setAttribute(a, v.attrs[a]); });
    bind(el, v.events);
    // Custom elements (tag with a hyphen, e.g. <fako-map>) manage their own children (Google Maps DOM).
    if (v.tag.indexOf('-') < 0) patchChildren(el, v.children);
    if ('value' in v.props && el.value !== v.props.value) el.value = v.props.value;
  }

  function patchChildren(parent, vs) {
    for (var i = 0; i < vs.length; i++) {
      var dom = parent.childNodes[i];
      if (!dom) parent.appendChild(create(vs[i]));
      else if (!same(dom, vs[i])) parent.replaceChild(create(vs[i]), dom);
      else update(dom, vs[i]);
    }
    while (parent.childNodes.length > vs.length) parent.removeChild(parent.lastChild);
  }

  function render() {
    pending = false;
    var inst = getInstance('root', rootName, {});
    patchChildren(mountEl, renderNodes(registry[rootName].tpl.childNodes, inst.renderVals() || {}, 'r'));
  }
  function schedule() { if (!pending && mountEl) { pending = true; Promise.resolve().then(render); } }

  window.__dcMount = function (name, el) {
    rootName = name;
    mountEl = el || document.getElementById('app');
    render();
  };
})();
