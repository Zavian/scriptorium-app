/** app-env.js -- how the tests open the real app: off the screen, and without opening folders. */

/** @param {string} home Where it keeps its things. @param {?number} port To steer its page by, as in a browser. */
export const appEnv = (home, port = null) => ({
  ...process.env,
  SCRIPTORIUM_HOME: home,
  SCRIPTORIUM_HIDDEN: '1',
  SCRIPTORIUM_NO_OPEN: '1',
  // Off the screen it would stop drawing, as a window does that others cover.
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: ['--disable-features=CalculateNativeWinOcclusion', port && `--remote-debugging-port=${port}`].filter(Boolean).join(' '),
});
