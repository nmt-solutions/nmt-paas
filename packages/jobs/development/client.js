/* global document, sessionStorage, crypto, fetch, setTimeout, Option */
const form = document.querySelector("form");
const task = document.querySelector("select");
const button = document.querySelector("button");
const input = document.querySelector("textarea");
const pairing = document.querySelector("#pair");
const error = document.querySelector("[role=alert]");
const run = document.querySelector("section");
const output = document.querySelector("pre");

let key = sessionStorage.getItem("jobs.local");
if (!key) {
  key = "nmt_local_" + crypto.getRandomValues(new Uint8Array(32)).toHex();
  sessionStorage.setItem("jobs.local", key);
}

function showError(message) {
  error.textContent = message;
  error.hidden = !message;
}

function render(latest) {
  run.hidden = !latest;
  if (!latest) return;
  run.querySelector("h2").textContent = latest.taskId + " · " + latest.state;
  const attempts =
    latest.attempts === 1 ? "1 attempt" : latest.attempts + " attempts";
  const checkpoints =
    latest.checkpoints === 1
      ? "1 checkpoint"
      : latest.checkpoints + " checkpoints";
  const resume =
    latest.resumesAt &&
    "Resumes at " + new Date(latest.resumesAt).toLocaleString();
  run.querySelector("p").textContent = [
    attempts,
    checkpoints,
    resume,
    latest.message,
  ]
    .filter(Boolean)
    .join(" · ");
  run.querySelector("code").textContent = latest.id;
  output.hidden = !latest.result;
  output.textContent = latest.result || "";
}

async function update(body) {
  button.disabled = true;
  showError("");
  try {
    const response = await fetch(body ? "/run" : "/state", {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + key,
      },
      body,
    });
    if (response.status === 400 || response.status === 404) {
      showError("Choose a task and enter valid JSON up to 256,000 bytes.");
      button.disabled = false;
      return;
    }
    if (response.status === 409) return update();
    if (response.status === 401) {
      showError("Use the paired tab or restart local development.");
      return;
    }
    if (!response.ok) throw Error();
    const { pair, tasks, latest } = await response.json();
    pairing.hidden = !pair;
    if (pair) {
      pairing.querySelector("b").textContent = pair;
      setTimeout(update, 500);
      return;
    }
    if (form.hidden) {
      for (const id of tasks) task.add(new Option(id, id));
      form.hidden = false;
    }
    render(latest);
    if (latest?.state === "Running" || latest?.state === "Waiting") {
      setTimeout(update, 500);
    } else {
      button.disabled = false;
    }
  } catch {
    showError(
      "Connection lost. Check your terminal and reload to see the latest run.",
    );
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  try {
    // JSON.stringify would silently turn an overflowing number into null.
    const payload = JSON.parse(input.value, (_, value) => {
      if (
        typeof value === "number" &&
        (!Number.isFinite(value) || Object.is(value, -0))
      ) {
        throw Error();
      }
      return value;
    });
    update(JSON.stringify({ taskId: task.value, payload }));
  } catch {
    showError("Enter valid JSON.");
  }
});
update();
