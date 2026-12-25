# Local review checks for #28

The review covers the integration base `d192fc9`. These checks use the
approved testing boundaries in #28.

- The console in Chromium checks owner actions, denial, status after reload,
  dependency ordering and the first customer rehearsal. The peers are local.
- The application API and signed SDK contracts exercise authorization, guest
  identity, delivery and cleanup. They cannot establish physical isolation.
- Disposable PostgreSQL exercises transaction races, ledger settlement,
  deadlines and the UTC reset. The fixture controls time and node replies.
- Private transport and adapter tests use synthetic, isolated peers. They
  cannot verify real providers, host enforcement or independent assessment.

Hosted identity and public execution remain closed.
