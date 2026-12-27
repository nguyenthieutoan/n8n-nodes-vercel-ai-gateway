import {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodeType,
	INodeTypeDescription,
	NodeOperationError,
} from 'n8n-workflow';
import {
	buildVercelGatewayPayload,
	extractModelId,
	normalizeBaseUrl,
	searchVercelModels,
	type VercelCredentials,
} from '../shared/vercelGatewayHelpers';

const DEFAULT_FALLBACK_DECISION_MODELS = [
	{ id: 'openai/gpt-6-luna-decisions', name: 'OpenAI: GPT-6 Luna Decisions' },
	{ id: 'typesafe-ai/jev-1.14.0', name: 'TypeSafe AI: Jev 1.14.0' },
	{ id: 'liquid/d1.2', name: 'Liquid AI: D1.2' },
	{ id: 'microsoft/decision-1.1', name: 'Microsoft: Decision 1.1' },
	{ id: 'perplexity/pplx-decider-v1.3', name: 'Perplexity: Decider v1.3' },
];

export function simplifyVercelDecisionResponse(
	response: Record<string, any>,
	flagAmbiguity: boolean,
	ambiguityThreshold: number,
): Record<string, any> {
	const answers: any[] = Array.isArray(response?.answers) ? response.answers : [];
	const decision: Record<string, unknown> = {};
	const verdict: Record<string, unknown> = {};
	let minConfidence = 1.0;
	let hasRefusal = false;

	for (const ans of answers) {
		const name = ans.name;
		if (!name) continue;

		if (ans.type === 'predicate') {
			const prob = typeof ans.probability === 'number' ? ans.probability : 0.5;
			decision[name] = prob;
			verdict[name] = prob >= 0.5;
			const certainty = Math.max(prob, 1 - prob);
			if (certainty < minConfidence) minConfidence = certainty;
		} else if (ans.type === 'choice') {
			decision[name] = ans.choice;
			verdict[name] = ans.choice;
			if (typeof ans.confidence === 'number' && ans.confidence < minConfidence) {
				minConfidence = ans.confidence;
			}
		} else if (ans.type === 'score') {
			decision[name] = ans.score;
			verdict[name] = ans.score;
			if (typeof ans.confidence === 'number' && ans.confidence < minConfidence) {
				minConfidence = ans.confidence;
			}
		} else if (ans.type === 'refusal') {
			decision[name] = null;
			verdict[name] = null;
			minConfidence = 0;
			hasRefusal = true;
		}
	}

	const simplified: Record<string, unknown> = {
		verdict,
		decision,
		confidence: answers.length > 0 ? Number(minConfidence.toFixed(4)) : null,
		...(hasRefusal ? { hasRefusal: true } : {}),
		model: response?.model,
		answers,
		usage: response?.usage,
		provider_metadata: response?.provider_metadata,
	};

	if (flagAmbiguity) {
		simplified.isAmbiguous = hasRefusal || minConfidence < ambiguityThreshold;
	}

	return simplified;
}

export class VercelAiGatewayDecisions implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Vercel AI Gateway Decisions',
		name: 'vercelAiGatewayDecisions',
		icon: { light: 'file:vercel.svg', dark: 'file:vercel.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{typeof $parameter["model"] === "object" ? ($parameter["model"]["value"] || "") : $parameter["model"]}}',
		description:
			'Make fast, typed, probabilistic decisions (Predicate, Choice, Score) using /v1/decisions on Vercel AI Gateway',
		defaults: {
			name: 'Vercel AI Gateway Decisions',
		},
		inputs: ['main'],
		outputs: ['main'],
		credentials: [
			{
				name: 'vercelAiGatewayCommunityApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Model Name or ID',
				name: 'model',
				type: 'resourceLocator',
				default: { mode: 'list', value: 'openai/gpt-6-luna-decisions' },
				required: true,
				description: 'Choose from live evaluation/decision models on Vercel AI Gateway or enter a custom ID',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchListMethod: 'searchModels',
							searchable: true,
						},
					},
					{
						displayName: 'ID',
						name: 'id',
						type: 'string',
						placeholder: 'openai/gpt-6-luna-decisions',
						validation: [
							{
								type: 'regex',
								properties: {
									regex: '.*',
									errorMessage: 'Not a valid model ID',
								},
							},
						],
					},
				],
			},
			{
				displayName: 'Input Mode',
				name: 'stateMode',
				type: 'options',
				options: [
					{
						name: 'Current Item Data ($json)',
						value: 'currentItem',
						description: 'Evaluate the entire incoming item JSON object using structured input_json',
					},
					{
						name: 'Visual Field Builder',
						value: 'fieldBuilder',
						description: 'Build key-value context fields visually',
					},
					{
						name: 'JSON Object',
						value: 'json',
						description: 'Supply structured JSON via expression or literal',
					},
					{
						name: 'Plain Text String',
						value: 'string',
						description: 'Provide raw text string to evaluate',
					},
				],
				default: 'currentItem',
				description: 'How to supply input context to the /v1/decisions endpoint',
			},
			{
				displayName: 'State Fields',
				name: 'stateFields',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				default: {},
				displayOptions: { show: { stateMode: ['fieldBuilder'] } },
				options: [
					{
						name: 'field',
						displayName: 'Field',
						values: [
							{
								displayName: 'Key',
								name: 'key',
								type: 'string',
								default: '',
								required: true,
							},
							{
								displayName: 'Value',
								name: 'value',
								type: 'string',
								default: '',
								required: true,
							},
						],
					},
				],
			},
			{
				displayName: 'Input JSON',
				name: 'stateJson',
				type: 'json',
				default: '{\n  "message": "Enter content to evaluate"\n}',
				displayOptions: { show: { stateMode: ['json'] } },
				required: true,
			},
			{
				displayName: 'Input Text',
				name: 'stateString',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				displayOptions: { show: { stateMode: ['string'] } },
				required: true,
			},
			{
				displayName: 'Questions Input Mode',
				name: 'questionMode',
				type: 'options',
				options: [
					{
						name: 'Visual Interactive Builder (Recommended)',
						value: 'builder',
						description: 'Define Predicate, Choice, and Score questions using form fields',
					},
					{
						name: 'Raw JSON Mode',
						value: 'json',
						description: 'Supply the questions array directly matching Vercel /v1/decisions schema',
					},
				],
				default: 'builder',
			},
			{
				displayName: 'Questions Builder',
				name: 'questionsBuilder',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				default: {},
				displayOptions: { show: { questionMode: ['builder'] } },
				options: [
					{
						name: 'question',
						displayName: 'Question',
						values: [
							{
								displayName: 'Question Name (Key)',
								name: 'name',
								type: 'string',
								default: '',
								placeholder: 'damaged',
								required: true,
							},
							{
								displayName: 'Decision Type',
								name: 'type',
								type: 'options',
								options: [
									{
										name: 'Yes / No (Predicate)',
										value: 'predicate',
										description: 'Evaluates whether condition holds true (probability 0.0 to 1.0)',
									},
									{
										name: 'Choice (Pick 1 Option)',
										value: 'choice',
										description: 'Picks the winning option from predefined choices',
									},
									{
										name: 'Score (Ordered Scale)',
										value: 'score',
										description: 'Places input on an ordered scale of labels',
									},
								],
								default: 'predicate',
							},
							{
								displayName: 'Instructions / Question',
								name: 'instructions',
								type: 'string',
								typeOptions: { rows: 2 },
								default: '',
								placeholder: 'Does the customer report a damaged item?',
								required: true,
							},
							{
								displayName: 'Choice Options',
								name: 'choiceOptions',
								type: 'fixedCollection',
								typeOptions: { multipleValues: true },
								default: {},
								displayOptions: { show: { type: ['choice'] } },
								options: [
									{
										name: 'option',
										displayName: 'Option',
										values: [
											{
												displayName: 'Value',
												name: 'value',
												type: 'string',
												default: '',
												placeholder: 'billing',
												required: true,
											},
											{
												displayName: 'Description',
												name: 'description',
												type: 'string',
												default: '',
												placeholder: 'Refunds and payments',
											},
										],
									},
								],
							},
							{
								displayName: 'Scale Levels (Ordered)',
								name: 'scoreLevels',
								type: 'fixedCollection',
								typeOptions: { multipleValues: true },
								default: {},
								displayOptions: { show: { type: ['score'] } },
								options: [
									{
										name: 'level',
										displayName: 'Level',
										values: [
											{
												displayName: 'Label',
												name: 'label',
												type: 'string',
												default: '',
												placeholder: 'low',
												required: true,
											},
											{
												displayName: 'Description (Optional)',
												name: 'description',
												type: 'string',
												default: '',
											},
										],
									},
								],
							},
						],
					},
				],
			},
			{
				displayName: 'Questions JSON',
				name: 'questionsJson',
				type: 'json',
				default:
					'[\n  {\n    "type": "predicate",\n    "name": "is_urgent",\n    "instructions": "Does this request require urgent action?"\n  }\n]',
				displayOptions: { show: { questionMode: ['json'] } },
				required: true,
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Simplify Output',
						name: 'simplify',
						type: 'boolean',
						default: true,
						description:
							'Whether to expose flattened $json.verdict and $json.decision fields for easy IF/Switch routing',
					},
					{
						displayName: 'Flag Ambiguity',
						name: 'flagAmbiguity',
						type: 'boolean',
						default: false,
						description: 'Whether to mark uncertain results with isAmbiguous: true',
					},
					{
						displayName: 'Ambiguity Confidence Threshold',
						name: 'ambiguityThreshold',
						type: 'number',
						typeOptions: { minValue: 0.1, maxValue: 0.99, numberStepSize: 0.05 },
						default: 0.6,
						displayOptions: { show: { flagAmbiguity: [true] } },
						description: 'Confidence threshold below which isAmbiguous becomes true',
					},
					{
						displayName: 'Fallback Models',
						name: 'fallbackModels',
						type: 'string',
						default: '',
						placeholder: 'liquid/d1.2, openai/gpt-4o-mini',
						description: 'Comma-separated backup decision or language models on Vercel AI Gateway',
					},
					{
						displayName: 'Zero Data Retention (ZDR)',
						name: 'zeroDataRetention',
						type: 'boolean',
						default: false,
						description: 'Whether to route only to ZDR-compliant providers',
					},
					{
						displayName: 'Disallow Prompt Training',
						name: 'disallowPromptTraining',
						type: 'boolean',
						default: false,
						description: 'Whether to route only to providers that disallow training on input',
					},
					{
						displayName: 'Observability Tags',
						name: 'tags',
						type: 'string',
						default: '',
						placeholder: 'team:triage, env:prod',
						description: 'Comma-separated tags for Vercel AI Gateway observability',
					},
					{
						displayName: 'End-User ID',
						name: 'user',
						type: 'string',
						default: '',
						description: 'End-user identifier for spend tracking',
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			async searchModels(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
				return searchVercelModels(this, {
					modelType: 'evaluation',
					filter,
					fallbackModels: DEFAULT_FALLBACK_DECISION_MODELS,
				});
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = (await this.getCredentials('vercelAiGatewayCommunityApi')) as VercelCredentials;
		const baseUrl = normalizeBaseUrl(credentials.baseUrl);

		for (let i = 0; i < items.length; i++) {
			try {
				const model = extractModelId(this.getNodeParameter('model', i));
				const stateMode = this.getNodeParameter('stateMode', i, 'currentItem') as string;
				const questionMode = this.getNodeParameter('questionMode', i, 'builder') as string;
				const options = (this.getNodeParameter('options', i, {}) as Record<string, any>) || {};

				let inputPayload: unknown;
				if (stateMode === 'currentItem') {
					inputPayload = [
						{
							role: 'user',
							content: [{ type: 'input_json', data: items[i].json }],
						},
					];
				} else if (stateMode === 'fieldBuilder') {
					const fields = (this.getNodeParameter('stateFields', i, {}) as { field?: Array<{ key: string; value: string }> })
						.field || [];
					const obj: Record<string, string> = {};
					for (const f of fields) {
						if (f.key) obj[f.key] = f.value;
					}
					inputPayload = [
						{
							role: 'user',
							content: [{ type: 'input_json', data: obj }],
						},
					];
				} else if (stateMode === 'json') {
					const rawJson = this.getNodeParameter('stateJson', i);
					const parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
					if (typeof parsed === 'string') {
						inputPayload = parsed;
					} else if (
						parsed &&
						typeof parsed === 'object' &&
						(!Array.isArray(parsed) || (parsed.length > 0 && parsed.every((el) => el && typeof el === 'object' && !Array.isArray(el))))
					) {
						inputPayload = [
							{
								role: 'user',
								content: [{ type: 'input_json', data: parsed }],
							},
						];
					} else {
						inputPayload = [
							{
								role: 'user',
								content: [{ type: 'input_json', data: { value: parsed } }],
							},
						];
					}
				} else {
					inputPayload = this.getNodeParameter('stateString', i, '') as string;
				}

				let questions: any[] = [];
				if (questionMode === 'json') {
					const rawQ = this.getNodeParameter('questionsJson', i);
					const parsedQ = typeof rawQ === 'string' ? JSON.parse(rawQ) : rawQ;
					questions = Array.isArray(parsedQ) ? parsedQ : Object.values(parsedQ || {});
				} else {
					const built =
						(this.getNodeParameter('questionsBuilder', i, {}) as { question?: any[] }).question || [];
					questions = built.map((q) => {
						const qObj: Record<string, any> = {
							type: q.type || 'predicate',
							instructions: q.instructions,
						};
						if (q.name && String(q.name).trim()) {
							qObj.name = String(q.name).trim();
						}
						if (qObj.type === 'choice') {
							const opts = (q.choiceOptions?.option || []).filter((o: any) => o.value !== '');
							if (opts.length < 1 || opts.length > 255) {
								throw new NodeOperationError(
									this.getNode(),
									`Choice question '${qObj.name || 'unnamed'}' must have between 1 and 255 options`,
									{ itemIndex: i },
								);
							}
							qObj.choices = opts.map((o: any) => ({
								value: o.value,
								...(o.description ? { description: o.description } : {}),
							}));
						} else if (qObj.type === 'score') {
							const levels = (q.scoreLevels?.level || []).filter((l: any) => l.label !== '');
							if (levels.length < 2 || levels.length > 10) {
								throw new NodeOperationError(
									this.getNode(),
									`Score question '${qObj.name || 'unnamed'}' must have between 2 and 10 ordered levels`,
									{ itemIndex: i },
								);
							}
							qObj.levels = levels.map((l: any) => ({
								label: l.label,
								...(l.description ? { description: l.description } : {}),
							}));
						}
						return qObj;
					});
				}

				if (questions.length === 0) {
					throw new NodeOperationError(this.getNode(), 'At least one decision question is required', {
						itemIndex: i,
					});
				}

				const compiled = buildVercelGatewayPayload(options, undefined, credentials.defaultSessionId);
				const body: Record<string, any> = {
					model,
					input: inputPayload,
					questions,
				};
				if (Object.keys(compiled.gateway).length > 0) {
					body.providerOptions = { gateway: compiled.gateway };
				}

				const response = await this.helpers.request({
					method: 'POST',
					url: `${baseUrl}/decisions`,
					headers: {
						Authorization: `Bearer ${credentials.apiKey}`,
						'Content-Type': 'application/json',
						...compiled.headers,
					},
					body,
					json: true,
				});

				const simplify = options.simplify !== false;
				const flagAmbiguity = options.flagAmbiguity === true;
				const ambiguityThreshold =
					typeof options.ambiguityThreshold === 'number' ? options.ambiguityThreshold : 0.6;

				const outputJson = simplify
					? simplifyVercelDecisionResponse(response, flagAmbiguity, ambiguityThreshold)
					: response;

				returnData.push({
					json: outputJson,
					pairedItem: { item: i },
				});
			} catch (error: any) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: error.message },
						pairedItem: { item: i },
					});
					continue;
				}
				throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
