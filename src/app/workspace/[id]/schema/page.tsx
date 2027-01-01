import { notFound } from 'next/navigation';
import { requirePageUser } from '@/core/auth/session';
import { ensureDatabaseReady } from '@/db/bootstrap';
import { schemaRepo, workspaceRepo } from '@/db/repositories';
import { getBuiltInSchema, listBuiltInSchemas } from '@/schemas';
import { migrateFlatToRecursive } from '@/schemas/migrate';
import { SchemaManager } from '@/features/schema/schema-manager';

export const dynamic = 'force-dynamic';

export default async function SchemaPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  await requirePageUser();
  ensureDatabaseReady();
  const ws = workspaceRepo.getWorkspace(params.id);
  if (!ws) notFound();

  // Built-in ontologies are immutable; show them as published/read-only.
  const builtIn = getBuiltInSchema(ws.schemaId);
  const version = builtIn ? undefined : schemaRepo.getEditableVersion(ws.schemaId);
  const definition = builtIn
    ? migrateFlatToRecursive(builtIn)
    : version
      ? schemaRepo.getDefinitionByVersion(version.id)
      : null;
  const status = builtIn
    ? 'PUBLISHED'
    : ((version?.status ?? null) as 'DRAFT' | 'PUBLISHED' | null);

  return (
    <SchemaManager
      workspaceId={ws.id}
      workspaceName={ws.name}
      schemas={schemaRepo.listSchemas()}
      builtIns={listBuiltInSchemas().map((s) => ({ id: s.id, name: s.name }))}
      workspaceSchemaId={ws.schemaId}
      initialDefinition={definition}
      initialVersionId={version?.id ?? null}
      initialStatus={status}
    />
  );
}
