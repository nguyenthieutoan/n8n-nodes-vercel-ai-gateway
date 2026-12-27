import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class VercelAiGatewayCommunityApi implements ICredentialType {
	name = 'vercelAiGatewayCommunityApi';
	displayName = 'Vercel AI Gateway API';
	documentationUrl = 'https://vercel.com/docs/ai-gateway';
	icon = {
		light: 'file:vercel.svg' as const,
		dark: 'file:vercel.dark.svg' as const,
	};

	properties: INodeProperties[] = [
		{
			displayName: 'API Key or OIDC Token',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description: 'Your Vercel AI Gateway API key (vck_...) or Vercel OIDC token',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://ai-gateway.vercel.sh/v1',
			required: true,
			placeholder: 'https://ai-gateway.vercel.sh/v1',
			description: 'The base URL for the Vercel AI Gateway API (OpenAI-compatible /v1 endpoint)',
		},
		{
			displayName: 'Default Session ID (Optional)',
			name: 'defaultSessionId',
			type: 'string',
			default: '',
			description:
				'Optional default x-session-id header for prompt cache session affinity when not overridden per node',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '={{"Bearer " + $credentials.apiKey}}',
			},
		},
	};

	// /v1/credits requires valid authentication and consumes zero inference tokens.
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{($credentials.baseUrl || "https://ai-gateway.vercel.sh/v1").replace(/\\/+$/, "")}}',
			url: '/credits',
			method: 'GET',
		},
	};
}
