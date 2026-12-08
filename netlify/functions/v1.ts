import { handleV1Request } from '../../src/api/v1.ts';

export default async (req: Request): Promise<Response> => {
  return handleV1Request(req);
};

export const config = {
  path: ['/v1', '/v1/*'],
};
