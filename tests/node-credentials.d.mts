export const signingKey: string;
export const verificationKey: string;
export const nodeProcessSettings: NodeJS.ProcessEnv;
export function authorize(
  path: string,
  body?: string,
  method?: string,
): Promise<string>;
export function fixtureChallenge(
  req: import("node:http").IncomingMessage,
  res: import("node:http").ServerResponse,
): boolean;
