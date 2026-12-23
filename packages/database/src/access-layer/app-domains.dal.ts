import { eq } from "drizzle-orm";
import { database } from "..";
import env from "../env/vars";
import { AppDomains, DomainNames } from "../schema";
import { generateReadableRandomText } from "../utils/readable-random-text";

export const getAppDomains = async (appId: number) => {
  return await database.query.AppDomains.findMany({
    where: { appId: appId, resourceStatus: "active" },
  });
};

// Repository names may contain punctuation and exceed the DNS label limit.
// The app retains its original name. Only its generated label is normalized.
function label(value: string) {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .slice(0, 63)
      .replace(/^-+|-+$/g, "") || "app"
  );
}

export const createProductionDomain = async (
  appId: number,
  appName: string,
  userId: string,
  connection: Pick<typeof database, "select" | "insert"> = database,
) => {
  const base = env.variables.BASE_DOMAIN.toLowerCase().replace(/\.$/, "");
  const prefix = label(appName);
  let domain = `${prefix}.${base}`;
  for (;;) {
    const [reserved] = await connection
      .select({ domain: DomainNames.domain })
      .from(DomainNames)
      .where(eq(DomainNames.domain, domain));
    if (!reserved) {
      const [created] = await connection
        .insert(AppDomains)
        .values({ appId, domain, env: "production", userId, createdBy: userId })
        .onConflictDoNothing({ target: AppDomains.domain })
        .returning();
      if (created) return created;
    }

    const suffix = label(generateReadableRandomText()).slice(0, 32);
    domain = `${label(prefix.slice(0, 62 - suffix.length) + "-" + suffix)}.${base}`;
  }
};
