import { icon, inlineName } from "./ui.js";

export function serverTitle(origin, name) {
  return name ? `${name} (${origin})` : origin;
}

// Update labels in place so a rename in another view keeps the focused row.
export function updateServerNames(container, names) {
  for (const button of container.querySelectorAll(".serverPick")) {
    const { origin } = button.dataset;
    const name = names[origin] || "";
    button.dataset.name = name;
    const label = button.querySelector(".ctxMenuText");
    label.textContent = name || origin;
    if (name) {
      const address = document.createElement("span");
      address.className = "serverAddress";
      address.textContent = origin;
      label.append(address);
    }
    const title = serverTitle(origin, name);
    button.title = button.getAttribute("aria-pressed") === "true" ? `Current server · ${title}` : `Switch to ${title}`;
  }
}

function renameButton(button, rename, busy) {
  const { origin } = button.dataset;
  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = "linkBtn quiet serverRename";
  edit.textContent = "Rename";
  edit.setAttribute("aria-label", `Rename ${origin}`);
  edit.disabled = busy;
  edit.onclick = () => {
    const previous = button.dataset.name;
    function finish() {
      const focused = document.activeElement === input;
      input.replaceWith(edit);
      if (focused) edit.focus();
    }
    const input = inlineName("Server name", {
      allowEmpty: true, cancel: finish,
      commit(name) {
        finish();
        if (name !== previous) rename(origin, name);
      },
    });
    input.setAttribute("aria-label", `Name for ${origin}`);
    input.value = previous;
    input.maxLength = 80;
    edit.replaceWith(input);
    input.select();
  };
  return edit;
}

// Shared options rows and popup switcher, using the Connector's menu controls.
export function renderServerList(container, settings, { select, remove, rename, busy = false }) {
  container.replaceChildren();
  for (const origin of settings.servers) {
    const current = origin === settings.server;
    const row = document.createElement("div");
    row.className = "serverRow" + (current ? " current" : "");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ctxMenuItem ctxMenuItemIconed serverPick";
    button.dataset.origin = origin;
    button.setAttribute("aria-pressed", String(current));
    button.disabled = busy;
    const check = document.createElement("span");
    check.className = "ctxMenuIcon serverCheck";
    check.setAttribute("aria-hidden", "true");
    check.append(icon("check", "", 14, 2));
    const label = document.createElement("span");
    label.className = "ctxMenuText";
    button.append(check, label);
    button.onclick = () => select(origin);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "uiClose serverRemove";
    close.setAttribute("aria-label", `Remove ${origin}`);
    close.title = `Remove ${origin}`;
    close.disabled = busy;
    close.append(icon("x"));
    close.onclick = () => remove(origin);
    row.append(button);
    if (rename) row.append(renameButton(button, rename, busy));
    row.append(close);
    container.append(row);
  }
  updateServerNames(container, settings.serverNames);
  container.onkeydown = (event) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const buttons = [...container.querySelectorAll(".serverPick:not(:disabled)")];
    if (!buttons.length) return;
    event.preventDefault();
    const index = buttons.indexOf(document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
  };
}
