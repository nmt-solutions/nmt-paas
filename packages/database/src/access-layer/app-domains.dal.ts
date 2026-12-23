import { database } from "..";
import env from "../env/vars";
import { AppDomains } from "../schema";
import { generateReadableRandomText } from "../utils/readable-random-text";

export const getAppDomains = async (appId: number) => {
  return await database.query.AppDomains.findMany({
    where: { appId: appId, resourceStatus: "active" },
  });
};

export const createProductionDomain = async (
  appId: number,
  appName: string,
  userId: string,
  connection: Pick<typeof database, "query" | "insert"> = database,
) => {
  const base = env.variables.BASE_DOMAIN;
  let domain = `${appName}.${base}`;
  while (await connection.query.AppDomains.findFirst({ where: { domain } })) {
    domain = `${appName}-${generateReadableRandomText()}.${base}`;
  }

  const [created] = await connection
    .insert(AppDomains)
    .values({ appId, domain, env: "production", userId, createdBy: userId })
    .returning();
  return created;
};
