import { PGlite } from "@electric-sql/pglite";

// The socket server multiplexes several clients onto one PostgreSQL session.
// It pins an explicit transaction to its client, but otherwise switches after
// each protocol message. Switching between Parse and Sync can replace another
// client's unnamed statement or its bound parameters.
export class ConsoleDatabase extends PGlite {
  private awaitingSync = false;

  override execProtocolRawStream(
    message: Uint8Array,
    options: Parameters<PGlite["execProtocolRawStream"]>[1],
  ) {
    // The console's pg clients use Parse/Bind for parameterized queries.
    // Sync ends the exchange even if a statement failed. A new startup
    // packet or simple query also clears any abandoned exchange.
    const type = String.fromCharCode(message[0]!);
    if (type === "P" || type === "B") this.awaitingSync = true;
    if (type === "S" || type === "X" || type === "Q" || message[0] === 0) {
      this.awaitingSync = false;
    }
    return super.execProtocolRawStream(message, options);
  }

  override isInTransaction() {
    return this.awaitingSync || super.isInTransaction();
  }
}
