import {
  type WorkerRpcEndpoint,
  WorkerRpcServer,
} from '@/infrastructure/runtime/WorkerRpc';
import {
  googleStreetViewCoverageRenderMethod,
  renderGoogleStreetViewCoverageTile,
} from '@/infrastructure/streetView/googleStreetViewCoverage';

new WorkerRpcServer(globalThis as unknown as WorkerRpcEndpoint, {
  [googleStreetViewCoverageRenderMethod]: async (request, { signal }) => {
    const bitmap = await renderGoogleStreetViewCoverageTile(request, signal);
    return { value: bitmap, transfer: [bitmap] };
  },
});
