import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { loadApiTools } from '../../src/tools/registry.js';
import { ServiceCategory, type ToolDefinition } from '../../src/types.js';
import type { AivenClient } from '../../src/client.js';
import { redactSensitiveData, REDACTED_PLACEHOLDER } from '../../src/security.js';

const READ_TOOLS = [
  'aiven_managed_agents_environment_list',
  'aiven_managed_agents_environment_get',
  'aiven_managed_agents_environment_model_list',
  'aiven_managed_agents_agent_list',
  'aiven_managed_agents_agent_get',
  'aiven_managed_agents_session_list',
  'aiven_managed_agents_message_list',
  'aiven_managed_agents_integration_catalog',
  'aiven_managed_agents_environment_integration_list',
  'aiven_managed_agents_aiven_tier_list',
  'aiven_managed_agents_agent_aiven_get',
];
const WRITE_TOOLS = [
  'aiven_managed_agents_environment_create',
  'aiven_managed_agents_agent_create',
  'aiven_managed_agents_agent_update',
  'aiven_managed_agents_session_create',
  'aiven_managed_agents_message_send',
  'aiven_managed_agents_agent_aiven_connect',
  'aiven_managed_agents_schedule_create',
  'aiven_managed_agents_schedule_update',
];
const ALL_TOOLS = [...READ_TOOLS, ...WRITE_TOOLS].sort();

function mockClient(data: unknown = { ok: true }): {
  client: AivenClient;
  request: ReturnType<typeof vi.fn>;
} {
  const request = vi.fn().mockResolvedValue(data);
  const get = vi.fn().mockResolvedValue(data);
  const client = { get, post: request, put: request, delete: request, patch: request, request };
  return { client: client as unknown as AivenClient, request };
}

function managedAgentsTools(client: AivenClient = mockClient().client): ToolDefinition[] {
  return loadApiTools(client).filter((tool) => tool.category === ServiceCategory.ManagedAgents);
}

function managedAgentsTool(name: string, client?: AivenClient): ToolDefinition {
  const tool = managedAgentsTools(client).find((t) => t.name === name);
  if (!tool) throw new Error(`${name} not loaded`);
  return tool;
}

function rootShape(tool: ToolDefinition): z.ZodRawShape {
  const schema = tool.definition.inputSchema;
  if (!(schema instanceof z.ZodObject))
    throw new Error(`${tool.name} root schema is not an object`);
  return (schema as z.AnyZodObject).shape;
}

describe('managed-agents manifest', () => {
  it('loads the 19 allowlisted tools in the managed-agents category', () => {
    expect(
      managedAgentsTools()
        .map((t) => t.name)
        .sort()
    ).toEqual(ALL_TOOLS);
  });

  it('does not expose third-party integration create', () => {
    expect(managedAgentsTools().map((t) => t.name)).not.toContain(
      'aiven_managed_agents_environment_integration_create'
    );
  });

  it('marks read and write tools', () => {
    for (const tool of managedAgentsTools()) {
      const isWrite = WRITE_TOOLS.includes(tool.name);
      expect(tool.definition.annotations.readOnlyHint, tool.name).toBe(!isWrite);
    }
  });

  it('hides stream on message send and rejects unknown keys', () => {
    const schema = managedAgentsTool('aiven_managed_agents_message_send').definition.inputSchema;
    expect(
      rootShape(managedAgentsTool('aiven_managed_agents_message_send'))['stream']
    ).toBeUndefined();
    expect(
      schema.safeParse({
        organization_id: 'org1',
        project: 'proj',
        agent_id: 'agent1',
        session_id: 'sess1',
        message: 'hello',
      }).success
    ).toBe(true);
    expect(
      schema.safeParse({
        organization_id: 'org1',
        project: 'proj',
        agent_id: 'agent1',
        session_id: 'sess1',
        message: 'hello',
        stream: true,
      }).success
    ).toBe(false);
  });

  it('sends stream false when sending a message', async () => {
    const { client, request } = mockClient({ messages: [] });

    await managedAgentsTool('aiven_managed_agents_message_send', client).handler({
      organization_id: 'org1',
      project: 'proj',
      agent_id: 'agent1',
      session_id: 'sess1',
      message: 'hello',
    });

    expect(request).toHaveBeenCalledWith(
      'POST',
      '/organization/org1/project/proj/managed-agents/agent/agent1/session/sess1/message',
      { message: 'hello', stream: false },
      expect.objectContaining({
        toolName: 'aiven_managed_agents_message_send',
      })
    );
  });

  it('requires environment when connecting Aiven to an agent', () => {
    const schema = managedAgentsTool('aiven_managed_agents_agent_aiven_connect').definition
      .inputSchema;
    expect(
      schema.safeParse({
        organization_id: 'org1',
        project: 'proj',
        agent_id: 'agent1',
        environment: 'managed-agents-abc',
      }).success
    ).toBe(true);
    expect(
      schema.safeParse({
        organization_id: 'org1',
        project: 'proj',
        agent_id: 'agent1',
      }).success
    ).toBe(false);
  });

  it('points third-party connect requests at Console', () => {
    for (const name of [
      'aiven_managed_agents_integration_catalog',
      'aiven_managed_agents_environment_integration_list',
      'aiven_managed_agents_agent_create',
      'aiven_managed_agents_agent_update',
    ]) {
      const description = managedAgentsTool(name).definition.description;
      expect(description, name).toMatch(/Console/);
      expect(description, name).toMatch(/Agents/);
      expect(description, name).toMatch(/paste/i);
    }
  });

  it('says schedule list, get, and delete are unavailable through MCP', () => {
    for (const name of [
      'aiven_managed_agents_schedule_create',
      'aiven_managed_agents_schedule_update',
    ]) {
      expect(managedAgentsTool(name).definition.description, name).toMatch(
        /Listing, getting, and deleting schedules is not available through MCP/
      );
    }
  });

  it('redacts service_uri on environment responses', () => {
    const redacted = redactSensitiveData({
      environments: [
        { name: 'managed-agents-abc', service_uri: 'https://user:pass@example.invalid' },
      ],
    });
    expect(redacted).toEqual({
      environments: [{ name: 'managed-agents-abc', service_uri: REDACTED_PLACEHOLDER }],
    });
  });
});
