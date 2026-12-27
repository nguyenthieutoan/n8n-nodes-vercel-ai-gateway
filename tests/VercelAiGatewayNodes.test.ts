import { mock } from 'jest-mock-extended';
import {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	ISupplyDataFunctions,
	NodeConnectionTypes,
} from 'n8n-workflow';
import { VercelAiGatewayCommunityApi } from '../credentials/VercelAiGatewayCommunityApi.credentials';
import { VercelAiGateway } from '../nodes/VercelAiGateway/VercelAiGateway.node';
import { VercelAiGatewayChatModel } from '../nodes/VercelAiGatewayChatModel/VercelAiGatewayChatModel.node';
import { EmbeddingsVercelAiGateway } from '../nodes/EmbeddingsVercelAiGateway/EmbeddingsVercelAiGateway.node';
import { RerankerVercelAiGateway } from '../nodes/RerankerVercelAiGateway/RerankerVercelAiGateway.node';
import { VercelAiGatewayDecisions } from '../nodes/VercelAiGatewayDecisions/VercelAiGatewayDecisions.node';
import { VercelAiGatewayImage } from '../nodes/VercelAiGatewayImage/VercelAiGatewayImage.node';

describe('n8n-nodes-vercel-ai-gateway Suite', () => {
	const mockCreds = {
		apiKey: 'vck_test_secret',
		baseUrl: 'https://ai-gateway.vercel.sh/v1',
		defaultSessionId: '',
	};

	describe('VercelAiGatewayCommunityApi Credentials', () => {
		it('masks apiKey and tests connection via zero-cost GET /credits', () => {
			const creds = new VercelAiGatewayCommunityApi();
			const apiKeyProp = creds.properties.find((p) => p.name === 'apiKey');
			expect(apiKeyProp?.typeOptions?.password).toBe(true);
			expect(creds.test.request.url).toBe('/credits');
			expect(creds.test.request.method).toBe('GET');
		});
	});

	describe('VercelAiGateway Action Node', () => {
		let node: VercelAiGateway;

		beforeEach(() => {
			node = new VercelAiGateway();
		});

		it('executes chat message with system prompt, gateway caching, fallbacks, ZDR, and session affinity', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getInputData.mockReturnValue([{ json: {} }]);
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.helpers = { request: jest.fn().mockResolvedValue({ id: 'gen_1', choices: [] }) } as any;
			ctx.getNodeParameter.mockImplementation((name: string) => {
				if (name === 'operation') return 'message';
				if (name === 'model') return { mode: 'list', value: 'anthropic/claude-sonnet-4.6' };
				if (name === 'prompt') return 'Summarize OKRs';
				if (name === 'systemPrompt') return 'You are concise.';
				if (name === 'options') {
					return {
						cachingStrategy: 'auto',
						fallbackModels: 'google/gemini-2.5-flash',
						zeroDataRetention: true,
						disallowPromptTraining: true,
						sessionId: 'agent-run-1',
						tags: 'dept:ops',
					};
				}
				return undefined;
			});

			const out = await node.execute.call(ctx);
			expect(out[0][0].json).toEqual({ id: 'gen_1', choices: [] });
			expect(ctx.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					method: 'POST',
					url: 'https://ai-gateway.vercel.sh/v1/chat/completions',
					headers: expect.objectContaining({
						Authorization: 'Bearer vck_test_secret',
						'x-session-id': 'agent-run-1',
					}),
					body: expect.objectContaining({
						model: 'anthropic/claude-sonnet-4.6',
						messages: [
							{ role: 'system', content: 'You are concise.' },
							{ role: 'user', content: 'Summarize OKRs' },
						],
						providerOptions: {
							gateway: {
								models: ['google/gemini-2.5-flash'],
								zeroDataRetention: true,
								disallowPromptTraining: true,
								sessionId: 'agent-run-1',
								tags: ['dept:ops'],
								caching: 'auto',
							},
						},
					}),
				}),
			);
		});

		it('executes analyze with binary PDF using Vercel file.filename + file.file_data schema', async () => {
			const ctx = mock<IExecuteFunctions>();
			const pdfBytes = Buffer.from('%PDF-1.7 sample bytes', 'utf8');
			ctx.getInputData.mockReturnValue([
				{ json: {}, binary: { data: { data: '', mimeType: 'application/pdf', fileExtension: 'pdf', fileName: 'contract.pdf' } } },
			]);
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.helpers = {
				request: jest.fn().mockResolvedValue({ id: 'gen_pdf', choices: [] }),
				assertBinaryData: jest.fn().mockReturnValue({
					mimeType: 'application/pdf',
					fileExtension: 'pdf',
					fileName: 'contract.pdf',
				}),
				getBinaryDataBuffer: jest.fn().mockResolvedValue(pdfBytes),
			} as any;
			ctx.getNodeParameter.mockImplementation((name: string) => {
				if (name === 'operation') return 'analyze';
				if (name === 'model') return 'google/gemini-2.5-flash';
				if (name === 'prompt') return 'Read contract';
				if (name === 'mediaSource') return 'binary';
				if (name === 'contentType') return 'auto';
				if (name === 'allBinaries') return false;
				if (name === 'binaryPropertyName') return 'data';
				if (name === 'systemPrompt') return '';
				if (name === 'options') return { cachingStrategy: 'off' };
				return undefined;
			});

			await node.execute.call(ctx);
			const callBody = (ctx.helpers.request as jest.Mock).mock.calls[0][0].body;
			expect(callBody.messages[0].content[1]).toEqual({
				type: 'file',
				file: {
					filename: 'contract.pdf',
					file_data: `data:application/pdf;base64,${pdfBytes.toString('base64')}`,
				},
			});
		});

		it('executes analyze with binary audio and video URL using Vercel file.filename + file.file_data schema', async () => {
			const ctx = mock<IExecuteFunctions>();
			const audioBytes = Buffer.from('ID3-audio-bytes', 'utf8');
			ctx.getInputData.mockReturnValue([
				{ json: {}, binary: { data: { data: '', mimeType: 'audio/mpeg', fileExtension: 'mp3', fileName: 'voice.mp3' } } },
			]);
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.helpers = {
				request: jest.fn().mockResolvedValue({ id: 'gen_audio', choices: [] }),
				assertBinaryData: jest.fn().mockReturnValue({
					mimeType: 'audio/mpeg',
					fileExtension: 'mp3',
					fileName: 'voice.mp3',
				}),
				getBinaryDataBuffer: jest.fn().mockResolvedValue(audioBytes),
			} as any;
			ctx.getNodeParameter.mockImplementation((name: string) => {
				if (name === 'operation') return 'analyze';
				if (name === 'model') return 'google/gemini-2.5-flash';
				if (name === 'prompt') return 'Transcribe audio';
				if (name === 'mediaSource') return 'binary';
				if (name === 'contentType') return 'audio';
				if (name === 'allBinaries') return false;
				if (name === 'binaryPropertyName') return 'data';
				if (name === 'systemPrompt') return 'You are a transcriber.';
				if (name === 'options') return { cachingStrategy: 'auto' };
				return undefined;
			});

			await node.execute.call(ctx);
			const callBody = (ctx.helpers.request as jest.Mock).mock.calls[0][0].body;
			expect(callBody.messages[1].content[1]).toEqual({
				type: 'file',
				file: {
					filename: 'voice.mp3',
					file_data: `data:audio/mpeg;base64,${audioBytes.toString('base64')}`,
				},
			});
		});

		it('fetches credits balance cleanly on getCredits operation', async () => {
			const ctx = mock<IExecuteFunctions>();
			ctx.getInputData.mockReturnValue([{ json: {} }]);
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.helpers = {
				request: jest.fn().mockResolvedValue({ balance: '42.50', total_used: '7.50' }),
			} as any;
			ctx.getNodeParameter.mockImplementation((name: string) => {
				if (name === 'operation') return 'getCredits';
				return undefined;
			});

			const out = await node.execute.call(ctx);
			expect(out[0][0].json).toEqual({ balance: '42.50', total_used: '7.50' });
			expect(ctx.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					method: 'GET',
					url: 'https://ai-gateway.vercel.sh/v1/credits',
				}),
			);
		});

		it('loads provider endpoints with pricing, ZDR, and cache badges', async () => {
			const ctx = mock<ILoadOptionsFunctions>();
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.getNodeParameter.mockReturnValue({ mode: 'list', value: 'anthropic/claude-sonnet-4.6' });
			ctx.helpers = {
				request: jest.fn().mockResolvedValue({
					data: {
						endpoints: [
							{
								provider_name: 'bedrock',
								pricing: { prompt: '0.000003', completion: '0.000015', input_cache_read: '0.0000003' },
								has_zdr: true,
								has_no_training: true,
								tags: ['explicit-caching'],
								latency_last_1h: { p50: 420 },
								uptime_last_1d: 99.98,
							},
						],
					},
				}),
			} as any;

			const providers = await node.methods.loadOptions.getProviders.call(ctx);
			expect(providers.length).toBe(2);
			expect(providers[1].value).toBe('bedrock');
			expect(providers[1].name).toContain('ZDR');
			expect(providers[1].name).toContain('No-Train');
			expect(providers[1].name).toContain('Explicit-Cache');
		});

		it('declares loadOptionsDependsOn with model.value on all nodes with providerEndpoint dropdowns', () => {
			const nodesWithProviders = [
				new VercelAiGateway(),
				new VercelAiGatewayChatModel(),
				new EmbeddingsVercelAiGateway(),
			];
			for (const n of nodesWithProviders) {
				const optionsProp = n.description.properties.find((p) => p.name === 'options');
				const providerProp = (optionsProp?.options as any[])?.find((o) => o.name === 'providerEndpoint');
				expect(providerProp?.typeOptions?.loadOptionsDependsOn).toContain('model.value');
			}
		});
	});

	describe('VercelAiGatewayChatModel Sub-Node', () => {
		it('exposes AiLanguageModel output and returns ChatOpenAI configured with Vercel Gateway fetch', async () => {
			const node = new VercelAiGatewayChatModel();
			expect(node.description.outputs).toEqual([NodeConnectionTypes.AiLanguageModel]);

			const ctx = mock<ISupplyDataFunctions>();
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.getNodeParameter.mockImplementation((name: string) => {
				if (name === 'model') return { mode: 'list', value: 'anthropic/claude-sonnet-4.6' };
				if (name === 'options') {
					return {
						cachingStrategy: 'auto',
						temperature: 0.3,
						maxTokens: 1024,
						fallbackModels: 'openai/gpt-4o-mini',
						zeroDataRetention: true,
					};
				}
				return undefined;
			});

			const result = await node.supplyData.call(ctx, 0);
			expect(result.response).toBeDefined();
			expect((result.response as any).model).toBe('anthropic/claude-sonnet-4.6');
		});
	});

	describe('EmbeddingsVercelAiGateway Sub-Node', () => {
		it('exposes AiEmbedding output and creates OpenAIEmbeddings instance', async () => {
			const node = new EmbeddingsVercelAiGateway();
			expect(node.description.outputs).toEqual([NodeConnectionTypes.AiEmbedding]);

			const ctx = mock<ISupplyDataFunctions>();
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.getNodeParameter.mockImplementation((name: string) => {
				if (name === 'model') return { mode: 'list', value: 'openai/text-embedding-3-small' };
				if (name === 'options') return { dimensions: 512, zeroDataRetention: true };
				return undefined;
			});

			const result = await node.supplyData.call(ctx, 0);
			expect(result.response).toBeDefined();
		});
	});

	describe('RerankerVercelAiGateway Sub-Node', () => {
		it('exposes AiReranker output and calls native POST /v1/rerank with top_n & metadata score', async () => {
			const node = new RerankerVercelAiGateway();
			expect(node.description.outputs).toEqual([NodeConnectionTypes.AiReranker]);

			const originalFetch = global.fetch;
			global.fetch = jest.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						results: [
							{ index: 1, relevance_score: 0.96 },
							{ index: 0, relevance_score: 0.22 },
						],
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } },
				),
			) as any;

			try {
				const ctx = mock<ISupplyDataFunctions>();
				ctx.getCredentials.mockResolvedValue(mockCreds);
				ctx.getNodeParameter.mockImplementation((name: string) => {
					if (name === 'model') return { mode: 'list', value: 'cohere/rerank-v3.5' };
					if (name === 'options') return { topN: 2, zeroDataRetention: true };
					return undefined;
				});

				const supplied = await node.supplyData.call(ctx, 0);
				const docs = [
					{ pageContent: 'Unrelated text', metadata: { id: 1 } },
					{ pageContent: 'Matching answer', metadata: { id: 2 } },
				];
				const compressed = await (supplied.response as any).compressDocuments(docs, 'answer');

				expect(global.fetch).toHaveBeenCalledWith(
					'https://ai-gateway.vercel.sh/v1/rerank',
					expect.objectContaining({
						method: 'POST',
						body: expect.stringContaining('"top_n":2'),
					}),
				);
				expect(compressed).toHaveLength(2);
				expect(compressed[0].pageContent).toBe('Matching answer');
				expect(compressed[0].metadata.relevanceScore).toBe(0.96);
			} finally {
				global.fetch = originalFetch;
			}
		});
	});

	describe('VercelAiGatewayDecisions Node', () => {
		it('calls /v1/decisions and simplifies predicate, choice, and score outputs cleanly', async () => {
			const node = new VercelAiGatewayDecisions();
			const ctx = mock<IExecuteFunctions>();
			ctx.getInputData.mockReturnValue([{ json: { ticket: 'App crashes at checkout' } }]);
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.helpers = {
				request: jest.fn().mockResolvedValue({
					model: 'openai/gpt-6-luna-decisions',
					answers: [
						{ type: 'predicate', name: 'is_bug', probability: 0.94 },
						{ type: 'choice', name: 'team', choice: 'engineering', confidence: 0.88 },
						{ type: 'score', name: 'urgency', score: 1.8, confidence: 0.72 },
					],
					usage: { input_tokens: 55, output_tokens: 0, total_tokens: 55 },
				}),
			} as any;
			ctx.getNodeParameter.mockImplementation((name: string) => {
				if (name === 'model') return { mode: 'list', value: 'openai/gpt-6-luna-decisions' };
				if (name === 'stateMode') return 'currentItem';
				if (name === 'questionMode') return 'builder';
				if (name === 'questionsBuilder') {
					return {
						question: [
							{ name: 'is_bug', type: 'predicate', instructions: 'Is this a software bug?' },
							{
								name: 'team',
								type: 'choice',
								instructions: 'Pick team',
								choiceOptions: { option: [{ value: 'engineering', description: 'Code issues' }] },
							},
						],
					};
				}
				if (name === 'options') {
					return { simplify: true, flagAmbiguity: true, ambiguityThreshold: 0.8 };
				}
				return undefined;
			});

			const out = await node.execute.call(ctx);
			expect(out[0][0].json.verdict).toEqual({
				is_bug: true,
				team: 'engineering',
				urgency: 1.8,
			});
			expect(out[0][0].json.isAmbiguous).toBe(true); // minConfidence 0.72 < 0.80
		});
		it('handles refusal answers in Decisions by flagging ambiguity and setting confidence to 0', async () => {
			const node = new VercelAiGatewayDecisions();
			const ctx = mock<IExecuteFunctions>();
			ctx.getInputData.mockReturnValue([{ json: { text: 'ambiguous' } }]);
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.helpers = {
				request: jest.fn().mockResolvedValue({
					model: 'openai/gpt-6-luna-decisions',
					answers: [{ type: 'refusal', name: 'safe_check' }],
				}),
			} as any;
			ctx.getNodeParameter.mockImplementation((name: string) => {
				if (name === 'model') return 'openai/gpt-6-luna-decisions';
				if (name === 'stateMode') return 'currentItem';
				if (name === 'questionMode') return 'builder';
				if (name === 'questionsBuilder') {
					return { question: [{ name: 'safe_check', type: 'predicate', instructions: 'Check safety' }] };
				}
				if (name === 'options') return { simplify: true, flagAmbiguity: true, ambiguityThreshold: 0.7 };
				return undefined;
			});

			const out = await node.execute.call(ctx);
			expect(out[0][0].json.verdict).toEqual({ safe_check: null });
			expect(out[0][0].json.confidence).toBe(0);
			expect(out[0][0].json.hasRefusal).toBe(true);
			expect(out[0][0].json.isAmbiguous).toBe(true);
		});
	});

	describe('VercelAiGatewayImage Node', () => {
		it('routes image-only model to /v1/images/generations and outputs n8n binary data', async () => {
			const node = new VercelAiGatewayImage();
			const imgBytes = Buffer.from('fake-png-bytes');
			const ctx = mock<IExecuteFunctions>();
			ctx.getInputData.mockReturnValue([{ json: {} }]);
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.helpers = {
				request: jest.fn().mockResolvedValue({
					created: 12345,
					data: [{ b64_json: imgBytes.toString('base64'), media_type: 'image/png' }],
				}),
				prepareBinaryData: jest.fn().mockResolvedValue({ data: 'prepared-binary', mimeType: 'image/png' }),
			} as any;
			ctx.getNodeParameter.mockImplementation((name: string) => {
				if (name === 'model') return { mode: 'list', value: 'openai/gpt-image-2' };
				if (name === 'prompt') return 'Minimalist triangle icon';
				if (name === 'apiMode') return 'auto';
				if (name === 'mode') return 'textToImage';
				if (name === 'options') return { size: '1024x1024', simplify: true };
				return undefined;
			});

			const out = await node.execute.call(ctx);
			expect(ctx.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					method: 'POST',
					url: 'https://ai-gateway.vercel.sh/v1/images/generations',
				}),
			);
			expect(out[0][0].binary?.data).toBeDefined();
			expect(out[0][0].json.model).toBe('openai/gpt-image-2');
		});

		it('routes image-only model in imageToImage mode to /v1/images/edits with images array', async () => {
			const node = new VercelAiGatewayImage();
			const srcBytes = Buffer.from('source-png');
			const outBytes = Buffer.from('edited-png');
			const ctx = mock<IExecuteFunctions>();
			ctx.getInputData.mockReturnValue([{ json: {} }]);
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.helpers = {
				request: jest.fn().mockResolvedValue({
					data: [{ b64_json: outBytes.toString('base64'), media_type: 'image/png' }],
				}),
				assertBinaryData: jest.fn().mockReturnValue({ mimeType: 'image/png' }),
				getBinaryDataBuffer: jest.fn().mockResolvedValue(srcBytes),
				prepareBinaryData: jest.fn().mockResolvedValue({ data: 'prepared-binary', mimeType: 'image/png' }),
			} as any;
			ctx.getNodeParameter.mockImplementation((name: string) => {
				if (name === 'model') return { mode: 'list', value: 'openai/gpt-image-2' };
				if (name === 'prompt') return 'Make it watercolor';
				if (name === 'apiMode') return 'auto';
				if (name === 'mode') return 'imageToImage';
				if (name === 'referenceSource') return 'binary';
				if (name === 'binaryPropertyName') return 'data';
				if (name === 'options') return { simplify: true };
				return undefined;
			});

			await node.execute.call(ctx);
			expect(ctx.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					method: 'POST',
					url: 'https://ai-gateway.vercel.sh/v1/images/edits',
					body: expect.objectContaining({
						model: 'openai/gpt-image-2',
						prompt: 'Make it watercolor',
						images: [{ image_url: `data:image/png;base64,${srcBytes.toString('base64')}` }],
					}),
				}),
			);
		});

		it('discovers both image-only and multimodal image-generation models in searchModels', async () => {
			const node = new VercelAiGatewayImage();
			const ctx = mock<ILoadOptionsFunctions>();
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.helpers = {
				request: jest.fn().mockResolvedValue({
					data: [
						{ id: 'openai/gpt-image-2', name: 'GPT Image 2', type: 'image', tags: ['image-generation'] },
						{ id: 'google/gemini-3.1-flash-image', name: 'Gemini 3.1 Flash Image', type: 'language', tags: ['image-generation', 'vision'] },
						{ id: 'anthropic/claude-sonnet-4.6', name: 'Claude Sonnet 4.6', type: 'language', tags: ['vision'] },
					],
				}),
			} as any;

			const res = await node.methods.listSearch.searchModels.call(ctx);
			expect(res.results.map((r) => r.value)).toEqual([
				'google/gemini-3.1-flash-image',
				'openai/gpt-image-2',
			]);
		});

		it('routes multimodal image LLM (Gemini) to /v1/chat/completions with modalities:["text","image"]', async () => {
			const node = new VercelAiGatewayImage();
			const imgBytes = Buffer.from('gemini-img-bytes');
			const ctx = mock<IExecuteFunctions>();
			ctx.getInputData.mockReturnValue([{ json: {} }]);
			ctx.getCredentials.mockResolvedValue(mockCreds);
			ctx.helpers = {
				request: jest.fn().mockResolvedValue({
					choices: [
						{
							message: {
								content: 'Here is the generated image.',
								images: [
									{
										type: 'image_url',
										image_url: { url: `data:image/png;base64,${imgBytes.toString('base64')}` },
									},
								],
							},
						},
					],
				}),
				prepareBinaryData: jest.fn().mockResolvedValue({ data: 'prepared-binary', mimeType: 'image/png' }),
			} as any;
			ctx.getNodeParameter.mockImplementation((name: string) => {
				if (name === 'model') return { mode: 'list', value: 'google/gemini-3.1-flash-image' };
				if (name === 'prompt') return 'Sunset over river';
				if (name === 'apiMode') return 'auto';
				if (name === 'mode') return 'textToImage';
				if (name === 'options') return { simplify: true };
				return undefined;
			});

			const out = await node.execute.call(ctx);
			expect(ctx.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					method: 'POST',
					url: 'https://ai-gateway.vercel.sh/v1/chat/completions',
					body: expect.objectContaining({
						modalities: ['text', 'image'],
					}),
				}),
			);
			expect(out[0][0].json.text).toBe('Here is the generated image.');
		});
	});
});
