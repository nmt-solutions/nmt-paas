/** An app is usable only by its owner while both it and its project are active. */
export const activeAppEligibility = (userId: string) => ({
  createdBy: userId,
  resourceStatus: "active" as const,
  project: { userId, resourceStatus: "active" as const },
});

/** An eligible app alone does not authorize every linked deployment. */
export const activeDeploymentEligibility = (userId: string) => ({
  createdBy: userId,
  userId,
  resourceStatus: "active" as const,
});
