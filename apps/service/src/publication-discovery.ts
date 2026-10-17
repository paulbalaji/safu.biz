import { z } from "zod";
import { safeTransactionSchema } from "@safu/core";
import {
  attestPublisherDeployment,
  publisherDeploymentSchema,
  type PublisherDeployment,
} from "@safu/core/publication-coordination";
import {
  publicationHistoryScopeSchema,
  scanPublishedProposals,
  scanPublishedEoaSignatures,
} from "@safu/core/publication-history";
import type { PublicationBackendClient } from "./publication-client.js";
import {
  checkPublicationAnchor,
  publicationSelectionSchema,
  type PublicationReadOptions,
} from "./publication-recovery.js";

export const publicationDiscoveryRequestSchema = z.strictObject({
  chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  safe: safeTransactionSchema.shape.to,
  fromBlock: z.string().max(78).pipe(safeTransactionSchema.shape.nonce),
  toBlock: z.string().max(78).pipe(safeTransactionSchema.shape.nonce),
  proposal: publicationSelectionSchema.optional(),
});
export type PublicationDiscoveryRequest = z.infer<typeof publicationDiscoveryRequestSchema>;

/** One finite page. Job ownership, retention quota and cursor commitment belong to its caller. */
export async function scanPublicationPage(
  input: unknown,
  deploymentInput: PublisherDeployment,
  client: PublicationBackendClient,
  options: PublicationReadOptions = {},
) {
  const request = publicationDiscoveryRequestSchema.parse(input);
  const deployment = publisherDeploymentSchema.parse(deploymentInput);
  if (request.chainId !== deployment.chainId) throw new Error("Publisher chain mismatch");
  const scope = publicationHistoryScopeSchema.parse({
    chainId: request.chainId,
    safe: request.safe,
    fromBlock: request.fromBlock,
    toBlock: request.toBlock,
    proposalPublisher: deployment.proposalPublisher.address,
    approvalPublisher: deployment.approvalPublisher.address,
  });
  const start = request.proposal
    ? deployment.approvalPublisher.deploymentBlock
    : deployment.proposalPublisher.deploymentBlock;
  if (
    BigInt(scope.fromBlock) < BigInt(start) ||
    BigInt(scope.toBlock) - BigInt(scope.fromBlock) + 1n > BigInt(deployment.policy.maxBlocksPerJob)
  )
    throw new Error("Publication page is outside its configured deployment range");
  options.signal?.throwIfAborted();
  const attestation = await attestPublisherDeployment(deployment, client, options.signal);
  const confirmedEnd =
    BigInt(attestation.observation.blockNumber) - BigInt(deployment.policy.confirmations - 1);
  if (BigInt(scope.toBlock) > confirmedEnd)
    throw new Error("Publication page includes blocks without the configured confirmations");
  if (request.proposal) {
    const page = await scanPublishedEoaSignatures(
      {
        scope,
        proposalReference: {
          ...request.proposal,
          chainId: deployment.chainId,
          publisher: deployment.proposalPublisher.address,
        },
      },
      client,
      options,
    );
    if (
      BigInt(page.proposalPublication.inclusion.blockNumber) <
        BigInt(deployment.proposalPublisher.deploymentBlock) ||
      BigInt(page.proposalPublication.inclusion.blockNumber) > confirmedEnd
    )
      throw new Error("Selected proposal is outside its configured confirmed deployment range");
    await checkPublicationAnchor(attestation, client, options.signal);
    return { kind: "approvals" as const, page, attestation };
  }
  const page = await scanPublishedProposals(scope, client, options);
  await checkPublicationAnchor(attestation, client, options.signal);
  return { kind: "proposals" as const, page, attestation };
}
export type PublicationDiscoveryPage = Awaited<ReturnType<typeof scanPublicationPage>>;
