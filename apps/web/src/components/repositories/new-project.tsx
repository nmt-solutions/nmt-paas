"use client";

import { RepositoryAccess, useRepositories } from "../github/repository-access";
import Repositories from "./repositories";

export default function GitHubImport() {
  const query = useRepositories();
  const repositories = query.data?.repositories;

  return (
    <div className="space-y-4">
      <RepositoryAccess query={query} />
      {query.isSuccess && repositories && repositories.length > 0 && (
        <Repositories repositories={repositories} />
      )}
    </div>
  );
}
