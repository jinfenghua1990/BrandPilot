export type ConnectorCapability =
  | 'read:original'
  | 'generate:image'
  | 'generate:video'
  | 'generate:copy'
  | 'review:ocr'
  | 'review:content'
  | 'publish:xiaohongshu'
  | 'publish:wechat'
  | 'publish:douyin';

export type ConnectorExecutionStatus = 'queued' | 'running' | 'succeeded' | 'requires_configuration' | 'mock_only' | 'failed' | 'cancelled';

export type ConnectorContext = {
  taskId: string;
  inputAssetIds: string[];
  idempotencyKey: string;
  payload?: Record<string, unknown>;
  connectorConfig?: Record<string, unknown>;
};

export type ConnectorOutput = {
  kind: 'creative' | 'composition';
  sourceAssetId?: string;
  name?: string;
  mediaType?: string;
  metadata?: Record<string, unknown>;
};

export type ConnectorFinding = {
  assetId?: string;
  category: string;
  severity: 'high' | 'medium' | 'low';
  message: string;
  suggestion: string;
  source: string;
};

export type ConnectorResult = {
  status: ConnectorExecutionStatus;
  externalJobId?: string;
  message: string;
  outputs?: ConnectorOutput[];
  findings?: ConnectorFinding[];
  reviewComplete?: boolean;
};

export type ConnectorHealth = {
  status: 'healthy' | 'degraded' | 'unconfigured' | 'mock';
  latencyMs?: number;
  message: string;
};

export interface ContentConnector {
  readonly id: string;
  readonly name: string;
  readonly implementation: 'custom_api' | 'third_party' | 'mock';
  readonly capabilities: ConnectorCapability[];
  healthCheck(): Promise<ConnectorHealth>;
  execute(context: ConnectorContext): Promise<ConnectorResult>;
}