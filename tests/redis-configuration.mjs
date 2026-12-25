// Send the fixture credential through stdin, never through the process list.
export function redisConfiguration(port, password) {
  return [
    "bind 127.0.0.1",
    "port " + port,
    "requirepass " + password,
    'save ""',
    "appendonly no",
    "",
  ].join("\n");
}
