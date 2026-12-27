import env from "../../../env/vars.js";
import { nodeAuth } from "./node-auth.js";

export const requireApiAuth = nodeAuth(env.variables.NODE_VERIFICATION_KEY);
