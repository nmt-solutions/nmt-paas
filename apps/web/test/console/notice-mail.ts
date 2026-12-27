import { createServer } from "node:http";
import { once } from "node:events";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { json } from "node:stream/consumers";

export async function noticeMailbox() {
  const apiKey = randomBytes(32).toString("hex");
  const secret = randomBytes(32);
  const sender = "updates@news.example.invalid";
  const recipient = "verified@example.invalid";
  const messages: {
    id: string;
    key: string;
    subject: string;
    text: string;
    notice: string;
    valid: boolean;
  }[] = [];
  const identity = { verified: true, wrongOwner: false, email: recipient };
  const transport = {
    loseResponse: false,
    reject: false,
    onReceive: undefined as (() => void) | undefined,
  };
  const server = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    const owner = request.url?.match(
      /^\/user_management\/users\/([^/]+)$/,
    )?.[1];
    if (owner) {
      response.end(
        JSON.stringify({
          object: "user",
          id: identity.wrongOwner ? "other" : owner,
          email: identity.email,
          email_verified: identity.verified,
        }),
      );
      return;
    }
    if (request.url !== "/emails" || request.method !== "POST") {
      response.writeHead(404).end();
      return;
    }
    const body = (await json(request)) as {
      from: string;
      to: string[];
      text: string;
      subject: string;
      tags: { name: string; value: string }[];
    };
    const key = String(request.headers["idempotency-key"]);
    const id = messages.find((item) => item.key === key)?.id ?? randomUUID();
    messages.push({
      id,
      key,
      subject: body.subject,
      text: body.text,
      notice: body.tags?.find((tag) => tag.name === "notice")?.value ?? "",
      valid:
        request.headers.authorization === "Bearer " + apiKey &&
        body.from === sender &&
        body.to.length === 1 &&
        body.to[0] === recipient,
    });
    if (transport.onReceive) transport.onReceive();
    else if (transport.loseResponse) response.destroy();
    else if (transport.reject) response.writeHead(422).end();
    else response.end(JSON.stringify({ id }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing fixture port");
  const port = address.port;
  return {
    port,
    identity,
    messages,
    transport,
    event(
      index: number,
      type: string,
      options: {
        id?: string;
        timestamp?: number;
        notice?: string;
        providerId?: string;
        to?: string;
        from?: string;
        altered?: boolean;
      } = {},
    ) {
      const sent = messages[index]!;
      const id = options.id ?? "msg_" + randomUUID();
      const timestamp = String(
        options.timestamp ?? Math.floor(Date.now() / 1000),
      );
      const body = JSON.stringify(
        {
          type: "email." + type,
          created_at: new Date().toISOString(),
          data: {
            email_id: options.providerId ?? sent.id,
            to: [options.to ?? recipient],
            from: options.from ?? sender,
            tags: { notice: options.notice ?? sent.notice },
          },
        },
        null,
        2,
      );
      const signature = createHmac("sha256", secret)
        .update(id + "." + timestamp + "." + body)
        .digest("base64");
      return {
        method: "POST",
        body: options.altered ? body + " " : body,
        headers: {
          "content-type": "application/json",
          "svix-id": id,
          "svix-timestamp": timestamp,
          "svix-signature": "v1," + signature,
        },
      };
    },
    env: {
      RESEND_API_KEY: apiKey,
      RESEND_WEBHOOK_SECRET: "whsec_" + secret.toString("base64"),
    },
    settings: {
      enabled: true,
      p17Passed: true,
      signedWebhooks: true,
      sender,
      keyFingerprint: createHash("sha256").update(apiKey).digest("hex"),
      verifiedDomain: "news.example.invalid",
      keyDomain: "news.example.invalid",
      permission: "sending_access",
    },
    fetch: ((input, init) => {
      if (String(input) !== "https://api.resend.com/emails")
        throw new Error("Invalid provider URL");
      return fetch("http://127.0.0.1:" + port + "/emails", init);
    }) as typeof fetch,
    close: () => server.close(),
  };
}
