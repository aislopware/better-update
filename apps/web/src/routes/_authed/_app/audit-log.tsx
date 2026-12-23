import { createFileRoute } from "@tanstack/react-router";

import { PageHeader } from "../../../components/page-header";
import { assertCapability } from "../../../lib/access";
import { IN_PLACE, fireAndForget } from "../../../lib/data-table";
import { AuditLogView, auditLogSearchSchema } from "./-audit-log-view";

const AuditLogPage = () => {
  const { activeOrg } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();

  return (
    <div className="flex w-full flex-col gap-6">
      <PageHeader
        title="Audit log"
        description="Review every action performed in this organization."
      />
      <AuditLogView
        // Rows stay on screen while new filters load. Those of another
        // organization must not.
        key={activeOrg.id}
        orgId={activeOrg.id}
        scopeLabel="your organization"
        search={search}
        onChangeSearch={(next) => {
          fireAndForget(navigate({ ...IN_PLACE, search: next }));
        }}
      />
    </div>
  );
};

export const Route = createFileRoute("/_authed/_app/audit-log")({
  validateSearch: auditLogSearchSchema,
  beforeLoad: async ({ context }) => {
    await assertCapability(context.queryClient, context.activeOrg.id, "canViewAuditLog");
  },
  component: AuditLogPage,
});
