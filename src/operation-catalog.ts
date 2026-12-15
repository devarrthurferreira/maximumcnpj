/** Authoritative managerial classification from naturezas (1).xlsx, CADASTRO B6:D624.
 * Column D (OPERAÇÃO) controls inclusion; descriptions never override this catalog.
 * 619 unique spreadsheet codes; 8000 and 9000 are explicit Maximum service rules.
 * Original workbook SHA-256: b5851bbc7a4bf99de20f2ab4713f0128616cc66e051821d10c32112180e0f5cd.
 * Browser-safe. Historical snapshots retain their original operation contract.
 */
export const OPERATION_CATALOG_VERSION = 'NATURE_OPERATIONS_2026_10_V1';
export const OPERATION_CATALOG_SOURCE_ROWS = 619;
export const OPERATION_CATALOG_GROUPS = Object.freeze({
  COMPRAS: Object.freeze(["1101","1102","1111","1113","1116","1117","1118","1120","1121","1122","1124","1125","1126","1128","1251","1252","1253","1254","1255","1256","1257","1301","1302","1303","1304","1305","1306","1351","1352","1353","1354","1355","1356","1360","1401","1403","1406","1407","1551","1556","1651","1652","1653","1932","1933","2101","2102","2111","2113","2116","2117","2118","2120","2121","2122","2124","2125","2126","2128","2251","2252","2253","2254","2255","2256","2257","2301","2302","2303","2304","2305","2306","2351","2352","2353","2354","2355","2356","2401","2403","2406","2407","2551","2556","2651","2652","2653","2932","2933","3101","3102","3126","3127","3128","3129","3251","3301","3351","3352","3353","3354","3355","3356","3551","3556","3651","3652","3653"]),
  VENDA: Object.freeze(["5101","5102","5103","5104","5105","5106","5109","5110","5111","5112","5113","5114","5115","5116","5117","5118","5119","5120","5122","5123","5124","5125","5129","5251","5252","5253","5254","5255","5256","5257","5258","5301","5302","5303","5304","5305","5306","5307","5351","5352","5353","5354","5355","5356","5357","5359","5360","5401","5402","5403","5405","5551","5651","5652","5653","5654","5655","5656","5667","5932","5933","6101","6102","6103","6104","6105","6106","6107","6108","6109","6110","6111","6112","6113","6114","6115","6116","6117","6118","6119","6120","6122","6123","6124","6125","6129","6251","6252","6253","6254","6255","6256","6257","6258","6301","6302","6303","6304","6305","6306","6307","6351","6352","6353","6354","6355","6356","6357","6359","6360","6401","6402","6403","6404","6551","6651","6652","6653","6654","6655","6656","6667","6932","6933","7101","7102","7105","7106","7127","7129","7251","7301","7358","7551","7651","7654","7667"]),
  DEVOLUCAO_VENDA: Object.freeze(["1201","1202","1203","1204","1208","1209","1212","1213","1214","1215","1216","1410","1411","1503","1504","1505","1506","1553","1660","1661","1662","2201","2202","2203","2204","2208","2209","2212","2213","2410","2411","2503","2504","2505","2506","2553","2660","2661","2662","3201","3202","3211","3212","3503","3553"]),
  DEVOLUCAO_COMPRA: Object.freeze(["5201","5202","5208","5209","5210","5410","5411","5412","5413","5503","5553","5555","5556","5660","5661","5662","5921","6201","6202","6208","6209","6210","6410","6411","6412","6413","6503","6553","6556","6660","6661","6662","7201","7202","7210","7211","7212","7553","7556"]),
  OUTRAS: Object.freeze(["1131","1132","1135","1151","1152","1153","1154","1159","1205","1206","1207","1408","1409","1414","1415","1451","1452","1453","1454","1455","1456","1501","1552","1554","1555","1557","1601","1602","1603","1604","1605","1657","1658","1659","1663","1664","1901","1902","1903","1904","1905","1906","1907","1908","1909","1910","1911","1912","1913","1914","1915","1916","1917","1918","1919","1920","1921","1922","1923","1924","1925","1926","1931","1934","1949","2131","2132","2135","2151","2152","2153","2154","2159","2205","2206","2207","2214","2215","2216","2408","2409","2414","2415","2451","2452","2453","2454","2455","2456","2501","2552","2554","2555","2557","2603","2657","2658","2659","2663","2664","2901","2902","2903","2904","2905","2906","2907","2908","2909","2910","2911","2912","2913","2914","2915","2916","2917","2918","2919","2920","2921","2922","2923","2924","2925","2931","2934","2949","3205","3206","3207","3552","3667","3930","3949","5131","5132","5151","5152","5153","5155","5156","5159","5160","5205","5206","5207","5213","5214","5215","5216","5408","5409","5414","5415","5451","5452","5453","5454","5455","5456","5501","5502","5504","5505","5552","5554","5557","5601","5602","5603","5605","5606","5657","5658","5659","5663","5664","5665","5666","5901","5902","5903","5904","5905","5906","5907","5908","5909","5910","5911","5912","5913","5914","5915","5916","5917","5918","5919","5920","5922","5923","5924","5925","5926","5927","5928","5929","5931","5934","5949","6131","6132","6151","6152","6153","6155","6156","6159","6160","6205","6206","6207","6213","6214","6215","6216","6408","6409","6414","6415","6451","6452","6453","6454","6455","6456","6501","6502","6504","6505","6552","6554","6555","6557","6603","6657","6658","6659","6663","6664","6665","6666","6901","6902","6903","6904","6905","6906","6907","6908","6909","6910","6911","6912","6913","6914","6915","6916","6917","6918","6919","6920","6921","6922","6923","6924","6925","6929","6931","6934","6949","7205","7206","7207","7501","7504","7552","7930","7949"]),
});
export type CatalogOperation = keyof typeof OPERATION_CATALOG_GROUPS | 'SERVICO_COMPRA' | 'SERVICO_VENDA' | 'NAO_CLASSIFICADA';
const operations = new Map<string, CatalogOperation>(Object.entries(OPERATION_CATALOG_GROUPS)
  .flatMap(([operation,codes]) => codes.map(code => [code,operation as CatalogOperation] as [string,CatalogOperation])));
operations.set('8000','SERVICO_COMPRA');
operations.set('9000','SERVICO_VENDA');
/** Normalize only the first four numeric digits, including suffixes and formatted nature codes. */
export function normalizeOperationNature(value: unknown): string {
  return String(value ?? '').replace(/\D/g,'').slice(0,4);
}
/** Unlike the 9000 service family, 9005 alone does not identify a rental. */
export function isRental9005002(value: unknown): boolean {
  return /^(?:9005002|9005\.002|9\.005\.002)$/.test(String(value ?? '').trim());
}
/** Strict ISS exclusion for pure movable-property rental nature codes. Never exclude sibling service codes. */
export function isIssExemptRentalNature(value: unknown): boolean {
  return isRental9005002(value) || /^90005(?:\.(?:001|002))?$/.test(String(value ?? '').trim());
}
export function classifyOperationNature(value: unknown): CatalogOperation {
  if (isRental9005002(value)) return 'SERVICO_VENDA';
  return operations.get(normalizeOperationNature(value)) ?? 'NAO_CLASSIFICADA';
}
/** Preserve the import catalogue for validation. Only the managerial sales base excludes these asset sales.
 * The legacy path is used solely to verify evidence captured before this exclusion. */
export function classifySalesNature(value: unknown, legacyAssetSales = false, legacyRentalSales = false): CatalogOperation {
  if (legacyRentalSales && isRental9005002(value)) return 'NAO_CLASSIFICADA';
  if (!legacyAssetSales && /^5\.?551(?:\.?00[12])?$/.test(String(value ?? '').trim())) return 'OUTRAS';
  return classifyOperationNature(value);
}
export function isPurchaseOperation(value: unknown): boolean {
  const operation = classifyOperationNature(value);
  return operation === 'COMPRAS' || operation === 'SERVICO_COMPRA';
}
export function isRevenueOperation(value: unknown): boolean {
  const operation = classifySalesNature(value);
  return operation === 'VENDA' || operation === 'SERVICO_VENDA';
}
