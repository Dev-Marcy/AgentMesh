import { endpointConfig } from "@/lib/config/runtime";

export const BACKEND_URL = endpointConfig(process.env).backendUrl;
