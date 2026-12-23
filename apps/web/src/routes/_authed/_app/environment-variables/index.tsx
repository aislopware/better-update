import { createFileRoute } from "@tanstack/react-router";

import { PageHeader } from "../../../../components/page-header";
import { assertCapability } from "../../../../lib/access";
import { IN_PLACE, fireAndForget } from "../../../../lib/data-table";
import { EnvVarsView, envVarsSearchSchema } from "./-env-vars-view";
import { EnvironmentsManager } from "./-environments-manager";

const GlobalEnvironmentVariablesPage = () => {
  const { activeOrg } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();

  return (
    <div className="flex w-full flex-col gap-6">
      <PageHeader
        title="Global environment variables"
        description="Organization-wide variables available to all projects. Projects can override a global by defining a variable with the same key."
      />
      <EnvironmentsManager orgId={activeOrg.id} />
      <EnvVarsView
        mode={{ kind: "global", orgId: activeOrg.id }}
        search={search}
        onChangeSearch={(patch) => {
          fireAndForget(navigate({ ...IN_PLACE, search: (prev) => ({ ...prev, ...patch }) }));
        }}
      />
    </div>
  );
};

export const Route = createFileRoute("/_authed/_app/environment-variables/")({
  validateSearch: envVarsSearchSchema,
  beforeLoad: async ({ context }) => {
    await assertCapability(context.queryClient, context.activeOrg.id, "canManageOrgEnvVars");
  },
  component: GlobalEnvironmentVariablesPage,
});
