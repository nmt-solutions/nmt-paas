import activation from "./activation.json";

// The original repository importer submits straight to the trusted Docker
// queue. Public customers must use the service release and reservation path.
export const privateImports =
  activation.workos === true &&
  activation.privateImports === true &&
  activation.publicWorkloads === false;
