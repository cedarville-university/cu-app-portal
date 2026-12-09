import { AUDIENCES, TENANT_ID } from "./audiences.mjs";
const instances = new WeakMap();
const policyLists = ["allowedUsers", "allowedGroups", "administrators"];
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const boundedText = (value, max, allowEmpty = false) => typeof value === "string" && value.length <= max &&
  (allowEmpty || value.trim().length > 0) && !/[\u0000-\u001f\u007f]/.test(value);
const copyPolicy = policy => ({ ...policy, ...Object.fromEntries(policyLists.map(key => [key, [...policy[key]]])) });

// Treat lookup replies as untrusted until the complete envelope and every result pass.
function validLookup(result, kind, state) {
  if (!result || result.schemaVersion !== 1 || result.kind !== kind ||
      !boundedText(result.appId, 200) || (state.appId !== undefined && result.appId !== state.appId) ||
      !uuid(result.tenantId) || result.tenantId.toLowerCase() !== TENANT_ID ||
      result.tenantId.toLowerCase() !== state.policy.tenantId?.toLowerCase() ||
      !Array.isArray(result.users) || !Array.isArray(result.groups) || typeof result.hasMore !== "boolean" ||
      result.users.length > 1 || result.groups.length > 25 ||
      (kind === "user" ? result.groups.length !== 0 : result.users.length !== 0)) return false;
  const ids = new Set();
  for (const entry of [...result.users, ...result.groups]) {
    if (!entry || !uuid(entry.objectId) || ids.has(entry.objectId.toLowerCase()) || !boundedText(entry.name, 256, kind === "user")) return false;
    if (kind === "user" && !boundedText(entry.email, 254)) return false;
    ids.add(entry.objectId.toLowerCase());
  }
  return true;
}

/** Browser UI only. The server must authorize every API read and write. */
export function mountAccessPage(root, { fetchImpl = fetch } = {}) {
  instances.get(root)?.destroy();
  let disposed = false;
  let generation = 0;
  let loading;
  let frozen = false;
  let draft;
  let filter = "";
  let known;
  let groups;
  const lookups = Object.fromEntries(["user", "group"].map(kind => [kind, { query: "", entries: [], text: "", error: false, busy: false, generation: 0 }]));
  const lifetime = new AbortController();
  const endpoint = "/api/access-control";
  const el = (tag, text) => { const node = document.createElement(tag); if (text) node.textContent = text; return node; };
  const message = status => status === 401 ? "Sign in again to manage access." : status === 403 ? "Only access administrators can manage access." : status === 409 ? "Access changed. Reload and review before saving." : "Access control is temporarily unavailable.";
  const request = async (options, url = endpoint) => {
    const response = await fetchImpl(url, { credentials: "same-origin", cache: "no-store", redirect: "error", signal: lifetime.signal, ...options });
    if (!response.ok) { const error = new Error(message(response.status)); error.status = response.status; throw error; }
    return response.json();
  };
  let state;
  function cancelLookup(kind) {
    const lookup = lookups[kind];
    ++lookup.generation; lookup.abort?.abort(); lookup.busy = false;
    lookup.entries = []; lookup.text = ""; lookup.error = false;
    lookup.update?.();
  }
  function cancelLookups() { for (const kind of ["user", "group"]) cancelLookup(kind); }
  const fail = error => {
    if (disposed) return;
    root.replaceChildren(el("h1", "Access"));
    const alert = el("p", message(error?.status)); alert.role = "alert"; root.append(alert);
    const reload = el("button", "Reload access settings"); reload.type = "button"; reload.onclick = () => load(); root.append(reload);
  };
  async function load() {
    if (disposed) return;
    const current = ++generation;
    cancelLookups();
    loading?.abort(); loading = new AbortController();
    try {
      const result = await request({ signal: loading.signal });
      if (disposed || current !== generation) return;
      state = result;
      if (!state || !Number.isSafeInteger(state.revision) || !state.policy || !Array.isArray(state.users) ||
          !["allowedUsers", "allowedGroups", "administrators"].every(key => Array.isArray(state.policy[key])) ||
          !state.currentUser?.objectId || typeof state.csrfToken !== "string" || !state.csrfToken) throw new Error();
      draft = copyPolicy(state.policy);
      frozen = false; filter = "";
      known = new Map(state.users.map(user => [user.objectId, user]));
      groups = new Map((Array.isArray(state.groups) ? state.groups : []).map(group => [group.objectId, group]));
      // Always retain the four verified audiences and their explanations.
      for (const group of AUDIENCES) groups.set(group.id, group);
      render();
    } catch (error) { if (!disposed && current === generation) fail(error); }
  }
  function render() {
    root.replaceChildren(el("h1", "Access"));
    root.append(el("p", "Allow specific people or anyone in a selected group. Either match grants access. Access administrators can always use this app and manage access."));
    root.append(el("p", state.directoryLookupEnabled === true
      ? "Find someone by their exact Cedarville email or find a group by name. Add a result to your draft, then review and confirm to grant access."
      : "Can't find someone? Ask them to sign in once, then reload. An email or name alone never grants access."));
    const form = el("form");
    // Lookup input validation must never block an unrelated policy review.
    form.noValidate = true;
    const status = el("p"); status.role = "status"; status.dataset.accessStatus = "";
    if (state.directoryLookupEnabled === true) {
      for (const kind of ["user", "group"]) renderLookup(form, kind);
    }
    const searchLabel = el("label", state.directoryLookupEnabled === true ? "Filter known people " : "Find a person ");
    const search = el("input"); search.type = "search"; search.value = filter; searchLabel.append(search); form.append(searchLabel);
    const titles = { allowedUsers: "Allowed people", allowedGroups: "Allowed groups", administrators: "Access administrators" };
    for (const [key, title] of Object.entries(titles)) {
      const fieldset = el("fieldset"); fieldset.append(el("legend", title));
      const choices = key === "allowedGroups" ? [...new Set([...groups.keys(), ...draft[key]])] : [...new Set([...known.keys(), ...draft[key]])];
      for (const value of choices) {
        const entry = key === "allowedGroups" ? groups.get(value) : known.get(value);
        const text = entry ? (key === "allowedGroups" ? `${entry.name} — ${entry.description || value}` : `${entry.name || entry.email || value}${entry.email && entry.name ? ` (${entry.email})` : ""}`) : `Resolved account/group: ${value}`;
        const label = el("label");
        if (key !== "allowedGroups") label.dataset.personSearch = text.toLowerCase();
        const checkbox = el("input"); checkbox.type = "checkbox"; checkbox.value = value; checkbox.dataset.list = key;
        checkbox.checked = draft[key].includes(value);
        checkbox.disabled = frozen || (key === "administrators" && value === state.currentUser.objectId);
        checkbox.onchange = () => {
          if (disposed || frozen || checkbox.disabled) return;
          draft[key] = checkbox.checked ? [...new Set([...draft[key], value])] : draft[key].filter(id => id !== value);
        };
        label.append(checkbox, document.createTextNode(` ${text}`)); fieldset.append(label);
      }
      form.append(fieldset);
    }
    function filterPeople() { for (const row of form.querySelectorAll("[data-person-search]")) row.hidden = !row.dataset.personSearch.includes(filter.toLowerCase().trim()); }
    search.oninput = () => { filter = search.value; filterPeople(); };
    filterPeople();
    const review = el("div"); review.dataset.review = ""; review.hidden = true;
    const reviewButton = el("button", "Review changes"); reviewButton.type = "submit";
    const save = el("button", "Confirm and save"); save.type = "button";
    const cancel = el("button", "Keep editing"); cancel.type = "button";
    let candidate;
    function edit() { review.hidden = true; reviewButton.hidden = false; candidate = undefined; }
    form.onchange = edit;
    form.onsubmit = event => {
      event.preventDefault();
      if (disposed || frozen) return;
      candidate = copyPolicy(draft);
      review.replaceChildren(el("h2", "Review access changes"));
      for (const [key, title] of Object.entries(titles)) {
        const selected = candidate[key].map(value => key === "allowedGroups"
          ? (groups.get(value)?.name ? `${groups.get(value).name} (${value})` : value)
          : known.get(value)?.email || value);
        review.append(el("p", `${title}: ${selected.length ? selected.join(", ") : "None"}`));
      }
      review.append(save, cancel); review.hidden = false; reviewButton.hidden = true;
    };
    cancel.onclick = edit;
    save.onclick = async () => {
      if (disposed || frozen || !candidate || save.disabled) return;
      ++generation; loading?.abort();
      frozen = true; cancelLookups();
      // Freeze editing while submitting; another edit requires another review.
      for (const input of form.querySelectorAll("input, button")) input.disabled = true;
      try {
        const result = await request({ method: "PUT", headers: { "Content-Type": "application/json", "X-CSRF-Token": state.csrfToken }, body: JSON.stringify({ expectedRevision: state.revision, policy: candidate }) });
        if (disposed) return;
        if (!Number.isSafeInteger(result.revision) || result.revision <= state.revision || !result.policy) throw new Error();
        state = { ...state, revision: result.revision, policy: result.policy }; draft = copyPolicy(result.policy); frozen = false; render();
        root.querySelector("[data-access-status]").textContent = "Access updated.";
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
  function renderLookup(form, kind) {
    const lookup = lookups[kind];
    const fieldset = el("fieldset"); fieldset.dataset.directoryLookup = kind;
    fieldset.append(el("legend", kind === "user" ? "Find a person in the directory" : "Find a group in the directory"));
    const row = el("div"); row.dataset.lookupControls = "";
    const label = el("label", kind === "user" ? "Cedarville email " : "Group name starts with ");
    const input = el("input"); input.type = kind === "user" ? "email" : "search";
    input.maxLength = kind === "user" ? 254 : 100; input.value = lookup.query; input.autocomplete = "off";
    label.append(input);
    const find = el("button", kind === "user" ? "Find person" : "Find groups"); find.type = "button";
    row.append(label, find); fieldset.append(row);
    const results = el("div"); results.dataset.lookupResults = "";
    const status = el("p"); status.role = "status";
    fieldset.append(status, results); form.append(fieldset);
    lookup.update = () => {
      if (disposed) return;
      status.textContent = lookup.text; status.role = lookup.error ? "alert" : "status";
      results.setAttribute("aria-busy", String(lookup.busy));
      results.replaceChildren();
      for (const entry of lookup.entries) {
        const candidate = el("div"); candidate.dataset.lookupCandidate = kind;
        candidate.append(el("p", kind === "user" ? `${entry.name || entry.email} (${entry.email})` : `${entry.name} — ${entry.objectId}`));
        const add = el("button", kind === "user" ? "Add person" : "Add group"); add.type = "button";
        add.setAttribute("aria-label", kind === "user" ? `Add person ${entry.email}` : `Add group ${entry.name} (${entry.objectId})`);
        add.disabled = frozen;
        add.onclick = () => {
          if (disposed || frozen || !lookup.entries.includes(entry)) return;
          const list = kind === "user" ? "allowedUsers" : "allowedGroups";
          if (kind === "user") known.set(entry.objectId, entry);
          else if (!AUDIENCES.some(group => group.id === entry.objectId)) groups.set(entry.objectId, entry);
          draft[list] = [...new Set([...draft[list], entry.objectId])];
          // Only an explicit choice changes the draft. The server still requires review/save.
          lookup.entries = lookup.entries.filter(item => item !== entry);
          lookup.text = `${kind === "user" ? "Person" : "Group"} added to your draft. Review and confirm to save access.`;
          filter = ""; render();
          const chosen = [...root.querySelectorAll(`input[data-list='${list}']`)].find(node => node.value === entry.objectId);
          chosen?.focus();
        };
        candidate.append(add); results.append(candidate);
      }
    };
    input.oninput = () => {
      if (disposed || frozen) return;
      lookup.query = input.value; cancelLookup(kind);
    };
    input.onkeydown = event => { if (event.key === "Enter") { event.preventDefault(); find.click(); } };
    find.onclick = async () => {
      if (disposed || frozen) return;
      const query = input.value.trim(); lookup.query = input.value;
      cancelLookup(kind);
      if (kind === "user" ? query.length > 254 || !/^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@cedarville\.edu$/i.test(query) :
          query.length < 2 || query.length > 100 || /[\u0000-\u001f\u007f]/.test(query)) {
        lookup.text = kind === "user" ? "Enter an exact, full Cedarville email address." : "Enter a group name prefix between 2 and 100 characters.";
        lookup.error = true; lookup.update(); input.focus(); return;
      }
      const current = ++lookup.generation;
      lookup.abort = new AbortController(); lookup.busy = true; lookup.text = "Searching the directory…"; lookup.update();
      try {
        const result = await request({ method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": state.csrfToken }, body: JSON.stringify({ kind, query }), signal: lookup.abort.signal }, `${endpoint}/lookup`);
        if (disposed || frozen || current !== lookup.generation) return;
        if (!validLookup(result, kind, state)) throw new Error("invalid-response");
        lookup.entries = (kind === "user" ? result.users : result.groups).map(entry => ({ ...entry, objectId: entry.objectId.toLowerCase() }));
        lookup.error = false;
        lookup.text = lookup.entries.length
          ? `Choose a result to add to your draft.${result.hasMore ? " More groups match; use a more specific name prefix to narrow the results." : ""}`
          : kind === "user" ? "No person found for that email address. Check the full Cedarville email and try again." : "No groups found. Check the name prefix and try again.";
      } catch (error) {
        if (disposed || frozen || current !== lookup.generation) return;
        lookup.entries = []; lookup.error = true;
        lookup.text = error?.status === 401 ? "Sign in again to search the directory." :
          error?.status === 403 ? "Directory search permission could not be verified. Reload access settings or contact your app administrator." :
          error?.status === 404 ? "Directory search is unavailable for this app. Ask the app administrator to check the directory lookup configuration." :
          error?.status === 409 ? "More than one person matches that email. Contact the app administrator to resolve the ambiguous account." :
          error?.status === 429 ? "Too many directory searches. Wait a minute, then try again." :
          "Directory search is unavailable or returned an invalid response. Try again later or contact your app administrator.";
      } finally {
        if (!disposed && !frozen && current === lookup.generation) { lookup.busy = false; lookup.update(); }
      }
    };
    input.disabled = find.disabled = frozen;
    lookup.update();
  }
  const controller = {
    ready: Promise.resolve(),
    destroy() {
      disposed = true; ++generation; loading?.abort(); cancelLookups(); lifetime.abort();
      if (instances.get(root) === controller) { instances.delete(root); root.replaceChildren(); }
    },
  };
  instances.set(root, controller);
  controller.ready = load();
  return controller;
}
