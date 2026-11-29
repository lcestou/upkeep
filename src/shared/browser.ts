/**
 * The names the browser-access server and the page it serves both read, each written once here: the token's shape,
 * the close code that signs a browser out, where the page keeps its sign-in, the header it sends it in, and the
 * places a sign-in link jumps to when it cannot sign in.
 */

/** What a browser-access token is made of: 32 random bytes in base64url, 43 characters. The sign-in value has the same shape. */
export const BROWSER_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The WebSocket close code that means signed out (a new link, or browser access turned off). Any other close is lost. */
export const SIGNED_OUT_CODE = 4401;

/** The page's storage key for its sign-in, per origin. */
export const SIGNIN_KEY = "upkeep-signin";

/** The header the page sends its sign-in in to /hello, and the one it states its own origin in. */
export const SIGNIN_HEADER = "X-Upkeep-Signin";
export const ORIGIN_HEADER = "X-Upkeep-Origin";

/** Where a sign-in link jumps when sign-ins are paused, and when its token is not the current one. */
export const JUMP_WAIT = "#wait";
export const JUMP_WRONG_LINK = "#wrong-link";
