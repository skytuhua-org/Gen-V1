import { getJson, postJson } from "../api";
import { checkedResponse } from "../response-validation";
import { projectFileResponseSchema, type ProjectFileResponse } from "../../../../packages/contracts/project-files";
import {
	manualEditCapabilityV1,
	manualEditSaveResponseV1,
	type ManualEditCapabilityV1,
	type ManualEditSaveRequestV1,
	type ManualEditSaveResponseV1,
} from "../../../../packages/contracts/manual-edit";

export type ProjectFileRead = ProjectFileResponse;

export function readProjectFile(
	base: string,
	query: string,
	path: string,
	signal: AbortSignal,
): Promise<ProjectFileRead> {
	const params = new URLSearchParams(query);
	params.set("path", path);
	return getJson<unknown>(base + "/file?" + params, signal).then((value) => checkedResponse(projectFileResponseSchema, value, "The project file response is invalid."));
}

export function readEditCapability(
	base: string,
	query: string,
	signal: AbortSignal,
): Promise<ManualEditCapabilityV1> {
	const params = new URLSearchParams(query);
	return getJson<unknown>(base + "/file/edit-capability?" + params, signal).then((value) => manualEditCapabilityV1.parse(value));
}

export function saveFile(
	base: string,
	input: ManualEditSaveRequestV1,
	signal?: AbortSignal,
): Promise<ManualEditSaveResponseV1> {
	return postJson<unknown>(base + "/file/save", input, signal).then((value) => manualEditSaveResponseV1.parse(value));
}
