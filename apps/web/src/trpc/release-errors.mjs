// Only these fixed, customer-facing refusals may be shown by the CLI.
// A transport error or server exception can contain private details.
export const releaseErrors = {
  checks: "Release checks are still pending.",
  review: "Review the current release details and try again.",
  busy: "A start is already pending. Check Hardware before making changes.",
  size: "This size is unavailable. Reopen Hardware to check your choices.",
  source:
    "Couldn’t verify the repository and branch. Check GitHub access and try again.",
  project: "This project is unavailable.",
};
