/**
 * The pages that offer Braino's connection to an app. Only they ask the gateway
 * which providers it covers, so every page that shows the choice belongs here.
 */
export function connectionScreen(path: string) {
  return /^\/(onboarding|integrations|collections\/(connect(\/[^/]+)?|add\/[^/]+)|extensions\/installed|admin\/defaults\/email)\/?$/.test(
    path,
  );
}
