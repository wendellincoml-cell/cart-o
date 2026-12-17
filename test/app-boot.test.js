import test from "node:test";
import assert from "node:assert/strict";

// Smoke test de inicialização: carrega o app.js inteiro com um DOM mínimo.
// Regressão do PR #9: uma linha no topo usava `$` antes da definição dele,
// o módulo morria no carregamento e nem o handler de login era registrado —
// a tela ficava no login, sem erro e sem conectar. A suíte passava porque
// nenhum teste carregava o app.js.
const listeners = new Map();

function makeElement(selector = "") {
  return {
    selector,
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    children: [],
    value: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    checked: false,
    append(...kids) { this.children.push(...kids); },
    appendChild(kid) { this.children.push(kid); return kid; },
    prepend() {},
    remove() {},
    addEventListener(type, fn) {
      const key = `${selector}:${type}`;
      listeners.set(key, [...(listeners.get(key) || []), fn]);
    },
    removeEventListener() {},
    querySelector: sel => makeElement(sel),
    querySelectorAll: () => [],
    closest: () => null,
    setAttribute() {},
    getAttribute: () => null,
    focus() {},
    click() {},
    showModal() {},
    close() {},
    reset() {}
  };
}

const elements = new Map();
globalThis.document = {
  querySelector(sel) {
    if (!elements.has(sel)) elements.set(sel, makeElement(sel));
    return elements.get(sel);
  },
  querySelectorAll: () => [],
  createElement: tag => makeElement(tag),
  body: makeElement("body"),
  documentElement: makeElement("html"),
  addEventListener() {}
};
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.sessionStorage = globalThis.localStorage;
globalThis.location = { href: "http://localhost/", origin: "http://localhost", reload() {} };
// Sem sessão: refreshSession() recebe 401 e mantém a tela de login.
globalThis.fetch = async () => ({
  ok: false,
  status: 401,
  json: async () => ({ error: "Não autenticado." }),
  text: async () => "",
  headers: { get: () => null }
});
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
globalThis.alert = () => {};
globalThis.confirm = () => true;
globalThis.prompt = () => null;

test("app.js carrega sem erro e registra o handler de login", async () => {
  await import("../app.js");
  // Deixa o refreshSession() inicial concluir.
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(
    (listeners.get("#login-form:submit") || []).length >= 1,
    "handler de submit do formulário de login não foi registrado"
  );
  const menuFilters = elements.get("#expense-menu-filters");
  assert.ok(menuFilters, "menu de filtros não foi acessado na inicialização");
  assert.equal(menuFilters.children[0]?.selector, ".expense-filters");
});
