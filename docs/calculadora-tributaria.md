# Simulador integrado · v0.74.0

## Origem e escopo

Motor portado da calculadora Maximum, repositório `devarrthurferreira/calculadora`, commit `d60e8bc3b2edcc2ebd4ff11cf584689f01d0d381`. Arquivos de referência: `src/lib/tax/{constants,engine,schema}.ts` e `src/lib/simulation.ts`. O modelo foi estendido nas versões posteriores; as mudanças de premissas são versionadas e conservam os snapshots anteriores. O adaptador troca somente a descrição da referência anual: receita mensal × 12 é estimativa, não RBT12 real consultada.

O cálculo gerencial compara Simples Puro, Simples Híbrido, Lucro Presumido e Lucro Real para 2027/2028. A homologação fiscal é independente desta integração. Não há alteração de declarações, notas, consultas ou dados financeiros originais.

## Contrato de entrada dos relatórios

`GET /api/v4/generations/:id/simulator?clientId=...` exige sessão ativa, workspace, vínculos da mesma empresa/geração, ambos os jobs COMPLETED/NET_V2 e conciliação integral de linhas, componentes e snapshots. Não recebe totais enviados pelo cliente. Retorna metadados dos arquivos, avisos de classificação e:

| Campo em centavos do arquivo | Campo no simulador |
|---|---|
| salesOptantCents | Faturamento vendas Optantes SN |
| salesNonOptantCents | Faturamento vendas Não Optantes SN |
| salesCpfCents | Faturamento Vendas de CPFs |
| purchasesOptantCents | Compras de empresas do Simples Nacional |
| purchasesNonOptantCents | Compras de empresas fora do Simples |

Somente CNPJ válido com OPTANTE explícito entra em Simples. Não confirmados conservam a fonte e entram no grupo gerencial Não optante. CPF é separado apenas nas vendas. Todas as linhas financeiras são preservadas; deduplicação serve para pesquisa/contagem de documentos, não para eliminar valores.

O usuário confirma que os dois arquivos representam o mesmo período e seleciona 1–12 meses. Os valores são divididos pelo período e arredondados em centavos com distribuição pelos maiores restos, de modo que os três grupos de vendas e os dois de compras somem o total mensal arredondado. O conteúdo importado não contém competência fiscal validada pelo sistema, portanto essa conferência é explícita.

## Formulário e modelo

A soma dos três grupos de faturamento vira `salesRevenue`. Compras viram `simplePurchases` e `regularPurchases`. Até a v0.20.3, `serviceRevenue`, `salaries`, `benefits`, `adminExpenses`, `rent` e `cardExpenses` eram preenchidos manualmente, com zero explícito se ausentes. A orientação para serviços era: não repetir serviços já registrados no relatório de vendas. Portanto, o serviço manual legado é uma receita mensal adicional ao total importado.

Desde a v0.21.0, serviços importados são separados das mercadorias e preenchem `serviceRevenue`, que passa a representar o total mensal de serviços do cenário e pode ser ajustado. A migração automática corrigida na v0.22.1 soma o serviço manual legado à média dos serviços importados, enquanto retira essa média dos grupos de mercadorias. Não divide nem multiplica novamente o valor manual mensal. O snapshot registra as três parcelas e mantém o original. Cenários já separados conservam seu ajuste em relação à base importada, sem aplicar novamente a regra legada.

Valores monetários em reais, não negativos e com duas casas; ano 2027/2028; vendas anexo I/II; serviços III/IV/V. Despesas continuam exigindo preenchimento manual, inclusive zero quando ausentes.

`calculateSimulation(draft)` recebe `{year,salesAnnex,serviceAnnex,values}` e retorna regimes, DRE anual, créditos, avisos e memória. O cadastro do cliente vem da geração, sem pedir novo cadastro. Grupos de compradores apenas discriminam as receitas; não alteram as alíquotas do motor original.

Premissas usadas na v0.46.0: CBS 11,3%, IBS 0,10%, ICMS 18%, ISS 5%, encargos 27,8%, créditos SN 1,5%+0,02%; vendas comércio/indústria, serviços III/IV/V; base presumida vendas 8%/12% e serviços 32%, acréscimo relativo de 10% nos coeficientes sobre parcela anual acima de R$5 milhões. ICMS/ISS fora do DAS e encargos extras permanecem conforme o wizard original; cenários que exigem ajustes expõem os alertas/indisponibilidade originais.

Essas taxas/bases são hipóteses do simulador. Classificar um fornecedor como fora do Simples, inclusive CPF ou não confirmado, não comprova crédito fiscal; o modelo mantém sua premissa de crédito, com aviso visível para conferência nas notas. IBS/CBS efetivos, enquadramento da atividade, fator R, benefícios, sublimite e peculiaridades setoriais exigem validação própria.

Na v0.64.0, o motor usa as referências de CBS de 11,20% e IBS de 0,10% adotadas na v0.63.0. O acréscimo dos coeficientes do Lucro Presumido para o excedente de R$ 5 milhões anuais segue a vigência de cada tributo no ano do cenário. [Memória de IRPJ e CSLL](irpj-adicional.md).

Desde a v0.69.0, a referência total de CBS e IBS é **10,50%**, sendo CBS de **10,40%** e IBS de **0,10%**. As reduções de saída são aplicadas proporcionalmente aos dois tributos, e os créditos regulares usam essa mesma referência. A mudança vale para novos cálculos; as DREs publicadas mantêm os parâmetros e valores da emissão.

## Simples Nacional com histórico parcial

Desde a v0.74.0, as novas DREs incluem Simples Puro e Híbrido e mantêm as opções de Lucro Presumido e Real. O comparativo usa a competência de origem e a data de abertura confirmada. O ano do cenário continua independente.

- A RBT12 informada manualmente e confirmada permanece fixa. O extrato continua sujeito à conferência do CNPJ, dos totais e da composição do próprio período de apuração.
- Uma janela completa conserva a regra anterior, inclusive para início de atividade. Nas janelas incompletas, o comparativo gerencial soma os valores disponíveis em centavos, sem extrapolar a soma. Um zero explícito conta como mês informado. A tabela registra os meses ausentes.
- Para fevereiro de 2026, se a janela de fevereiro de 2025 a janeiro de 2026 contém receitas apenas a partir de junho de 2025, entram oito competências. Março, abril e maio usam nove, dez e onze competências se as demais receitas estiverem informadas.
- Sem extrato ou valor manual, a referência vem das vendas e serviços dos relatórios de origem, respeitando a cobertura de saídas. Quando não há nenhum mês da janela disponível, a receita da própria competência, se informada, fornece uma estimativa separada, sem multiplicação por 12. Sem base, o Simples aparece com aviso. A DRE exclusivamente contábil continua sem receita fiscal presumida.
- Confira as estimativas com o PGDAS-D antes do uso fiscal. O limite do modelo, as validações de ICMS e a integridade documental permanecem vigentes. As grades antigas conservam os valores e as pendências originais.

## Conferência de CBS e IBS

A partir da v0.73.0, o crédito de cada competência depende dos fornecedores e das compras elegíveis. O valor calculado para cada tributo é igual no Simples Híbrido, no Lucro Presumido e no Lucro Real, mesmo que o usuário selecione apenas um deles. A linha de CBS/IBS do Simples Puro continua zerada.

1. Para cada grupo fornecedor, atribua à parcela elegível o ICMS da compra na mesma proporção. O simulador usa o ICMS das entradas registrado no cenário, limitado ao valor elegível. O grupo do Simples com impostos no DAS não tem ICMS destacado nessa composição.
2. Calcule o **valor líquido do produto** pela fórmula `(compra elegível − ICMS proporcional) ÷ (1 + taxa de CBS + taxa de IBS)`. Se a taxa de ICMS da compra é conhecida, o numerador equivale a `compra elegível × (1 − taxa de ICMS)`. Arredonde o valor líquido em centavos.
3. Multiplique esse valor pela taxa de CBS e pela taxa de IBS do grupo separadamente. Arredonde cada tributo em centavos e some os créditos dos grupos. A seleção de redução das saídas não altera essas taxas de compra.
4. Use esse crédito **C** na DRE e calcule **D − C** na mesma coluna. O crédito reduz o custo das compras uma única vez. O débito de cada regime considera o seu próprio ICMS e ISS sobre as saídas. O Híbrido conserva a partilha local do DAS. A diferença negativa indica saldo credor na simulação e compõe o total gerencial com seu sinal. Não há outra parcela de crédito, transferência automática nem devolução em dinheiro.
5. O consolidado soma os lançamentos mensais. O Lucro Real usa o resultado obtido com esse custo nas [provisões acumuladas](irpj-adicional.md). O Presumido mantém a receita por atividade descontados os débitos de CBS e IBS.

Para uma compra de R$ 100.000,00 com ICMS de 12% e taxas de CBS e IBS que somam 11,30%, o valor líquido é **R$ 79.065,59** (R$ 88.000,00 ÷ 1,113). O exemplo ilustra o divisor. Cada simulação usa os parâmetros do grupo de compra.

| Grupo de compra | CBS | IBS | Divisor de referência |
| --- | ---: | ---: | ---: |
| Simples com tributos no DAS | 1,50% | 0,02% | 1,0152 |
| Simples com CBS/IBS em regime regular | 10,40% | 0,10% | 1,105 |
| Fora do Simples | 10,40% | 0,10% | 1,105 |

No demonstrativo, **Outras despesas** reúne as despesas administrativas e o aluguel. O resultado operacional continua deduzindo cada despesa apenas uma vez. Os dois campos permanecem separados na entrada. Os modelos anteriores mantêm os valores capturados na emissão, inclusive a limitação por débito da v0.72.0.

A falta de transferência automática é uma premissa gerencial. Na apuração fiscal, confira os saldos de períodos anteriores, a elegibilidade dos créditos e os tributos incidentes nas operações, conforme os arts. 12, 41, 43 e 45 da [LC 214/2025 atualizada](https://www2.camara.leg.br/legin/fed/leicom/2025/leicomplementar-214-16-janeiro-2025-796905-normaatualizada-pl.html).

## Referências e validação

Fontes normativas originais em `TAX_SOURCES`: LC214/2025 consolidada (anexos XVIII–XXII e arts.47/344/347), LC123/2006, LC87/1996, Lei9.249/1995, LC224/2025 e Lei9.718/1998. A integração inicial usava CBS de 9,11%. Na v0.46.0, as simulações passaram a usar 11,3% como premissa solicitada, conforme referência calculada pelo TCU em 28/10/2026, ainda sujeita à fixação pelo Senado. Esse cenário não aplica automaticamente o redutor transitório de 0,1 ponto percentual de 2027/2028. As taxas, inclusive o crédito SN de 1,5%+0,02%, permanecem premissas do modelo, sem homologação como taxas oficiais universais. A memória e os avisos identificam as taxas efetivas de cada cálculo; snapshots antigos preservam seus parâmetros.

32 regressões do motor cobrem fixtures do original, faixas/limites, créditos, ISS, IRPJ, entrada inválida, determinismo e estimativa anual. Integrações conferem cinco totais, fonte, documentos repetidos, isolamento, snapshots divergentes e bloqueio de versão antiga. Navegador confere autofill, zero versus campo vazio, período, edição, restauração, exportação e DRE responsiva.

## Persistência e resultado

O rascunho de edição permanece no sessionStorage. Ao gerar, o navegador envia apenas o pedido validável a `POST /api/v4/simulations`: UUID, geração/empresa, período confirmado, cinco grupos mensais em BRL, draft com valores/ano/anexos e eventual parentSimulationId. O servidor reconcilia novamente as origens, confere somas/precisão, obtém parâmetros efetivos e calcula o resultado com o mesmo motor. Resultados ou fontes forjados no payload são rejeitados.

A coleção `simulations` guarda snapshot imutável: origem dos dois arquivos, totais importados e médias mensais, ajustes explícitos, draft, engineInput (taxas e bases efetivas), taxSources, resultado completo/DRE/avisos/memória, versão do modelo/commit do motor, autoria/data e parentSimulationId. Nenhum arquivo ou linha original é duplicado. Repetição idêntica do UUID retorna o mesmo registro; conteúdo diferente gera conflito.

GET do detalhe somente lê o snapshot do workspace. A listagem tem pesquisa por empresa/código/título/autor, filtros empresa/ano e paginação 20 por vez. Abrir um resultado não o altera, recalcula ou reconsulta. Para experimentar mudanças, a UI cria uma nova versão a partir da anterior; a gravação reconcilia a fonte atual e não substitui o histórico.

Gráficos usam os valores efetivos da simulação, identificando a escala mensal/anual, valores negativos, base nula e regimes indisponíveis. Avisos e premissas são agrupados em uma faixa expansível; ao abrir, todos os detalhes ficam visíveis. DRE permanece ao final com Indicador fixo.

Exportação JSON conserva todos os campos do snapshot, inclusive taxas/bases e proveniência. Cenários realizados antes do histórico persistente (v0.10.0) não existiam no MongoDB: precisam ser gerados novamente a partir da geração/rascunho disponível para serem registrados. Não há migração de resultados inexistentes.

Testes de integração validam repetição/concorrência, payload forjado, precisão, filtros, permissões, workspace, origem e preservação histórica. O fluxo completo é exercitado em MongoDB descartável com relatórios sintéticos de CPF, sem consultar provedores externos, e reabertura em nova sessão de navegador.
