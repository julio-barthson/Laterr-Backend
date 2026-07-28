import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

import type { WorkspaceContext } from '../guards/workspace.guard';

/** The workspace membership WorkspaceGuard resolved for this request. */
export const CurrentWorkspace = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => {
    const request = ctx
      .switchToHttp()
      .getRequest<Request & { workspace?: WorkspaceContext }>();

    return request.workspace;
  },
);
