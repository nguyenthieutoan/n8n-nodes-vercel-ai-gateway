import { VercelAiGatewayCommunityApi } from './credentials/VercelAiGatewayCommunityApi.credentials';
import { VercelAiGateway } from './nodes/VercelAiGateway/VercelAiGateway.node';
import { VercelAiGatewayChatModel } from './nodes/VercelAiGatewayChatModel/VercelAiGatewayChatModel.node';
import { EmbeddingsVercelAiGateway } from './nodes/EmbeddingsVercelAiGateway/EmbeddingsVercelAiGateway.node';
import { RerankerVercelAiGateway } from './nodes/RerankerVercelAiGateway/RerankerVercelAiGateway.node';
import { VercelAiGatewayDecisions } from './nodes/VercelAiGatewayDecisions/VercelAiGatewayDecisions.node';
import { VercelAiGatewayImage } from './nodes/VercelAiGatewayImage/VercelAiGatewayImage.node';

export const credentials = [VercelAiGatewayCommunityApi];
export const nodes = [
	VercelAiGateway,
	VercelAiGatewayChatModel,
	EmbeddingsVercelAiGateway,
	RerankerVercelAiGateway,
	VercelAiGatewayDecisions,
	VercelAiGatewayImage,
];
