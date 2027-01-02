// Every campaign after the first one, oldest first. The last one is current.
// Strict campaigns may publish a partial report, and count only evidence that was repeated.
// `until` is the Hub block that replaced the lending code of a past campaign. Its proof files are in the Git tag of its report.
export const campaigns = [
  {
    id: 'HUB-CHECK-2', report: 'HUB-R0002', sequence: 2, strict: false, until: 25073686,
    previous: '63968178b5ed9826a34f9e50eb3bbe2ff573d9c90cf51360ee76fc7482685c26',
    catalog: 'reports/HUB-R0002/data/catalog.json', suite: 'evidence/second.json',
    catalogDigest: '217a0df929898157c8d5ca6ec2d933a9416bfe23a75ce78d629ccfa96ad1f6dc'
  },
  {
    id: 'HUB-CHECK-3', report: 'HUB-R0003', sequence: 3, strict: true, until: 25193713,
    previous: 'ecbe5ab4d25a3da630b9e31bf8c5fb70f82a3e4751405f3f25f13ac6b79565b1',
    catalog: 'reports/HUB-R0003/data/catalog.json', suite: 'evidence/third.json',
    catalogDigest: 'e478f261baab198882eb959db6bb6c6545aca6b6ff7cd1a3555f19ecfcf28306'
  },
  {
    id: 'HUB-CHECK-4', report: 'HUB-R0004', sequence: 4, strict: true,
    previous: '3a54701cae41e09700293252086cd22b3b248e789ab3550eebda4d30c7c77e37',
    catalog: 'catalog/hub.json', suite: 'evidence/suite.json',
    // The only sentences that may differ from HUB-R0003, with their exact new text.
    // SEC-09 promised one unit for every operation, but the test allows a liquidation more. SEC-11 said "the current code" and now names the block.
    reworded: {
      'HUB-SEC-09-TEST': 'In each tested deposit, loan, repayment and withdrawal, rounding costs at most one transferable unit. In a tested liquidation that leaves collateral behind, it takes at most 0.000003 USDC or USDt, or 0.0000000001 DOT. When all collateral is taken, the collateral received is checked but not against this limit. Losses shared by lenders follow a separate bound. Remainders are accounted for.',
      'HUB-SEC-11-FUNDED': 'In the upgrade at Hub block 25073686, the pool records, contract balances, selected authorities and the position of the only depositor in three pools agree before and after.'
    }
  }
]
export const current = campaigns.at(-1)
export const campaign = id => campaigns.find(c => c.id === id)
export const isStrict = id => campaign(id)?.strict === true
export const strictReport = report => campaigns.find(c => c.strict && c.report === report)
