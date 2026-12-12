// Vite-style raw source imports used by the security-invariant test.
// (Wildcard module declarations must live in a script file, not a module.)
declare module "*?raw" {
  const content: string;
  export default content;
}
