import type { InferenceRequest, InferenceResponse, ModelProfile, Route, Usage, Price } from './generated.js';
export interface ProviderPort {
  infer(request: InferenceRequest, signal: AbortSignal): Promise<InferenceResponse>;
}
export interface ModelRouter {
  resolve(profile: ModelProfile, inputTokens: number): Route;
}
export interface Meter {
  estimateUsage(usage: Usage, price: Price): number;
}
