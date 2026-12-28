/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as apns from "../apns.js";
import type * as crons from "../crons.js";
import type * as http from "../http.js";
import type * as lib from "../lib.js";
import type * as mcpHttp from "../mcpHttp.js";
import type * as mcpRelay from "../mcpRelay.js";
import type * as mcpRelayLib from "../mcpRelayLib.js";
import type * as me from "../me.js";
import type * as phone from "../phone.js";
import type * as phoneLib from "../phoneLib.js";
import type * as push from "../push.js";
import type * as pushLib from "../pushLib.js";
import type * as pushValidators from "../pushValidators.js";
import type * as server from "../server.js";
import type * as sync from "../sync.js";
import type * as validators from "../validators.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  apns: typeof apns;
  crons: typeof crons;
  http: typeof http;
  lib: typeof lib;
  mcpHttp: typeof mcpHttp;
  mcpRelay: typeof mcpRelay;
  mcpRelayLib: typeof mcpRelayLib;
  me: typeof me;
  phone: typeof phone;
  phoneLib: typeof phoneLib;
  push: typeof push;
  pushLib: typeof pushLib;
  pushValidators: typeof pushValidators;
  server: typeof server;
  sync: typeof sync;
  validators: typeof validators;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("../betterAuth/_generated/component.js").ComponentApi<"betterAuth">;
};
