import {buildSimulationRbt12Schedule} from './simulator-rbt12.js';

/** Preserve fiscal competences independently of the optional Simples reference. */
export function selectAvailableRbt12Months(source,monthlyInputs,extraction){
  const schedule=buildSimulationRbt12Schedule(extraction,source.monthlyReports,source.analysisPeriod);
  return {source,monthlyInputs,schedule,omittedMonths:[]};
}
