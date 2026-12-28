import { domainToASCII, domainToUnicode } from "node:url";
import * as Schema from "effect/Schema";
import { appZone, consoleHost, numberedApp } from "../config/production-sites";

const Hostname = Schema.String.check(
  // Leave room for the _nmt label. Only ordinary ASCII DNS labels are
  // accepted. Exclude alternate numeric/IP forms before any URL parsing.
  Schema.isMaxLength(248),
  Schema.isPattern(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/),
);

export type DomainPolicy = {
  consoleHost: string;
  hostedZone: string;
  reservedZones: readonly string[];
};

export function customDomain(value: string, policy: DomainPolicy) {
  if (/[^a-zA-Z0-9.-]/.test(value)) return;
  const name = value.toLowerCase();
  if (!Schema.is(Hostname)(name)) return;
  // Some URL parsers leave malformed punycode untouched. A claimed A-label
  // must actually decode, and the origin must round-trip exactly.
  const decoded = domainToUnicode(name);
  if (
    decoded.split(".").some((label) => label.startsWith("xn--")) ||
    domainToASCII(decoded) !== name
  ) {
    return;
  }

  // This exception only allows a DNS verification request. The reservation,
  // current TXT proof and service ownership checks also apply to these names.
  if (name === appZone || name.endsWith("." + appZone)) {
    if (
      policy.consoleHost === consoleHost &&
      policy.hostedZone === appZone &&
      numberedApp(name)
    ) {
      return name;
    }
    return;
  }

  const reserved = [
    "localhost",
    "local",
    "internal",
    "home.arpa",
    "invalid",
    policy.consoleHost,
    policy.hostedZone,
    ...policy.reservedZones,
  ];
  for (const zone of reserved) {
    const host = zone.toLowerCase().replace(/\.$/, "");
    // Include parent names that could set a cookie for the console.
    if (
      !host ||
      name === host ||
      name.endsWith(`.${host}`) ||
      host.endsWith(`.${name}`)
    ) {
      return;
    }
  }
  return name;
}
