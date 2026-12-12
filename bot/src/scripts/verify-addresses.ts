import 'dotenv/config';

import { createPublicClient, http } from 'viem';
import { base } from 'viem/chains';
import { BASE_ADDRESSES } from '@fla/shared';

async function main(): Promise<void> {
  const rpcUrl = process.env.RPC_URL?.trim() || 'https://mainnet.base.org';
  const client = createPublicClient({ chain: base, transport: http(rpcUrl) });

  const chainId = await client.getChainId();
  if (chainId !== base.id) {
    throw new Error(`RPC is chain ${chainId}, expected Base ${base.id}`);
  }

  const block = await client.getBlockNumber();
  console.log(`Base RPC ok — chain ${chainId}, block ${block}\n`);

  let failures = 0;
  for (const [name, address] of Object.entries(BASE_ADDRESSES)) {
    try {
      const code = await client.getCode({ address });
      const ok = code !== undefined && code !== '0x';
      if (!ok) failures++;
      console.log(
        `${ok ? 'OK  ' : 'FAIL'}  ${name.padEnd(24)} ${address}` +
          (ok ? `  (${(code.length - 2) / 2} bytes)` : '  (no bytecode)'),
      );
    } catch (error) {
      failures++;
      console.log(
        `FAIL  ${name.padEnd(24)} ${address}  (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  if (failures > 0) {
    console.error(`\n${failures} address(es) failed verification. Do not go live.`);
    process.exitCode = 1;
  } else {
    console.log('\nAll addresses have bytecode on Base. Still review each contract before live use.');
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
