import { AUDIENCES } from "./audiences.mjs";
const instances = new WeakMap();

/** Browser UI only. The server must authorize every API read and write. */
export function mountAccessPage(root, { fetchImpl = fetch } = {}) {
  instances.get(root)?.destroy();
  let disposed = false;
  let generation = 0;
  let loading;
  const lifetime = new AbortController();
  const endpoint = "/api/access-control";
  const el = (tag, text) => { const node = document.createElement(tag); if (text) node.textContent = text; return node; };
  const message = status => status === 401 ? "Sign in again to manage access." : status === 403 ? "Only access administrators can manage access." : status === 409 ? "Access changed. Reload and review before saving." : "Access control is temporarily unavailable.";
  const request = async options => {
    const response = await fetchImpl(endpoint, { credentials: "same-origin", cache: "no-store", redirect: "error", signal: lifetime.signal, ...options });
    if (!response.ok) { const error = new Error(message(response.status)); error.status = response.status; throw error; }
    return response.json();
  };
  let state;
  const fail = error => {
    if (disposed) return;
    root.replaceChildren(el("h1", "Access"));
    const alert = el("p", message(error?.status)); alert.role = "alert"; root.append(alert);
    const reload = el("button", "Reload access settings"); reload.type = "button"; reload.onclick = () => load(); root.append(reload);
  };
  async function load() {
    if (disposed) return;
    const current = ++generation;
    loading?.abort(); loading = new AbortController();
    try {
      const result = await request({ signal: loading.signal });
      if (disposed || current !== generation) return;
      state = result;
      if (!state || !Number.isSafeInteger(state.revision) || !state.policy || !Array.isArray(state.users) ||
          !["allowedUsers", "allowedGroups", "administrators"].every(key => Array.isArray(state.policy[key])) ||
          !state.currentUser?.objectId || typeof state.csrfToken !== "string" || !state.csrfToken) throw new Error();
      render();
    } catch (error) { if (!disposed && current === generation) fail(error); }
  }
  function render() {
    root.replaceChildren(el("h1", "Access"));
    root.append(el("p", "Allow specific people or anyone in a selected group. Either match grants access. Access administrators can always use this app and manage access."));
    root.append(el("p", "Can't find someone? Ask them to sign in once, then reload. An email or name alone never grants access."));
    const form = el("form");
    const status = el("p"); status.role = "status";
    const searchLabel = el("label", "Find a person ");
    const search = el("input"); search.type = "search"; searchLabel.append(search); form.append(searchLabel);
    const known = new Map(state.users.map(user => [user.objectId, user]));
    const groups = new Map(AUDIENCES.map(group => [group.id, group]));
    const titles = { allowedUsers: "Allowed people", allowedGroups: "Allowed groups", administrators: "Access administrators" };
    for (const [key, title] of Object.entries(titles)) {
      const fieldset = el("fieldset"); fieldset.append(el("legend", title));
      const choices = key === "allowedGroups" ? [...new Set([...groups.keys(), ...state.policy[key]])] : [...new Set([...known.keys(), ...state.policy[key]])];
      for (const value of choices) {
        const entry = key === "allowedGroups" ? groups.get(value) : known.get(value);
        const text = entry ? (key === "allowedGroups" ? `${entry.name} — ${entry.description}` : `${entry.name || entry.email || value}${entry.email && entry.name ? ` (${entry.email})` : ""}`) : `Resolved account/group: ${value}`;
        const label = el("label");
        if (key !== "allowedGroups") label.dataset.personSearch = text.toLowerCase();
        const checkbox = el("input"); checkbox.type = "checkbox"; checkbox.value = value; checkbox.dataset.list = key;
        checkbox.checked = state.policy[key].includes(value);
        checkbox.disabled = key === "administrators" && value === state.currentUser.objectId;
        label.append(checkbox, document.createTextNode(` ${text}`)); fieldset.append(label);
      }
      form.append(fieldset);
    }
    search.oninput = () => { for (const row of form.querySelectorAll("[data-person-search]")) row.hidden = !row.dataset.personSearch.includes(search.value.toLowerCase().trim()); };
    const review = el("div"); review.dataset.review = ""; review.hidden = true;
    const reviewButton = el("button", "Review changes"); reviewButton.type = "submit";
    const save = el("button", "Confirm and save"); save.type = "button";
    const cancel = el("button", "Keep editing"); cancel.type = "button";
    let candidate;
    function edit() { review.hidden = true; reviewButton.hidden = false; candidate = undefined; }
    form.onchange = edit;
    form.onsubmit = event => {
      event.preventDefault();
      if (disposed) return;
      candidate = { ...state.policy };
      review.replaceChildren(el("h2", "Review access changes"));
      for (const [key, title] of Object.entries(titles)) {
        candidate[key] = [...form.querySelectorAll(`input[data-list='${key}']`)].filter(input => input.checked).map(input => input.value);
        const selected = candidate[key].map(value => key === "allowedGroups" ? groups.get(value)?.name || value : known.get(value)?.email || value);
        review.append(el("p", `${title}: ${selected.length ? selected.join(", ") : "None"}`));
      }
      review.append(save, cancel); review.hidden = false; reviewButton.hidden = true;
    };
    cancel.onclick = edit;
    save.onclick = async () => {
      if (disposed || !candidate || save.disabled) return;
      ++generation; loading?.abort();
      // Freeze editing while submitting; another edit requires another review.
      for (const input of form.querySelectorAll("input, button")) input.disabled = true;
      try {
        const result = await request({ method: "PUT", headers: { "Content-Type": "application/json", "X-CSRF-Token": state.csrfToken }, body: JSON.stringify({ expectedRevision: state.revision, policy: candidate }) });
        if (disposed) return;
        if (!Number.isSafeInteger(result.revision) || result.revision <= state.revision || !result.policy) throw new Error();
        state = { ...state, revision: result.revision, policy: result.policy }; render();
        root.querySelector("[role=status]").textContent = "Access updated.";
      } catch (error) {
        if (disposed) return;
        // A stale or uncertain write must be reloaded, never automatically replayed.
        if (error?.status === 401 || error?.status === 403) { fail(error); return; }
        status.textContent = message(error?.status); status.role = "alert";
        const reload = el("button", "Reload access settings"); reload.type = "button"; reload.onclick = () => load(); status.append(" ", reload);
      }
    };
    form.append(reviewButton, review, status); root.append(form);
  }
  const controller = {
    ready: Promise.resolve(),
    destroy() {
      disposed = true; ++generation; loading?.abort(); lifetime.abort();
      if (instances.get(root) === controller) { instances.delete(root); root.replaceChildren(); }
    },
  };
  instances.set(root, controller);
  controller.ready = load();
  return controller;
}
