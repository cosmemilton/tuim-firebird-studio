# Tuim Firebird Studio

Consulte dados, edite tabelas e procedures e analise planos de execução do Firebird. Use o Tuim na web com sua equipe ou no desktop com um perfil pessoal.

[Desktop para Windows e Linux](docs/desktop.md) · [Versão web no Windows](#iniciar-no-windows) · [Guia do Explorador](#explorador-de-bancos)

## Do catálogo ao plano de consulta

Neste exemplo, a conexão *Laboratório* reúne 30 objetos de um banco de estoque fictício em Firebird 3.0.14. Expanda **Tabelas** para abrir `PRODUTOS` ou use **Buscar em metadados** para localizar um campo pelo nome.

![Explorador do Tuim em tema claro com as sete tabelas de Laboratório, ações do banco e resumo do catálogo](docs/imagens/tuim-explorador.webp)

### Editar um campo

Em **PRODUTOS → Colunas**, selecione `PRECO`. A definição `NUMERIC(12, 4)` reserva oito dígitos para a parte inteira e quatro para a decimal. Confira o valor padrão e as dependências antes de escolher **Revisar alterações**.

![Editor de colunas em tema escuro com PRECO selecionado na grade e o painel de definição à direita, com precisão 12 e escala 4](docs/imagens/tuim-colunas.webp)

### Editar uma procedure

Abra **Procedures → SP_SALDO_ESTOQUE → Editar procedure**. Na aba **Parâmetros de entrada**, o valor padrão de `P_QUANTIDADE_MINIMA` é `0`. Em **Corpo PSQL**, veja como a rotina compara esse parâmetro com o saldo para calcular a saída `REPOR`. As saídas e as variáveis locais têm abas próprias.

![Editor de SP_SALDO_ESTOQUE com quatro parâmetros de entrada e os controles de tipo, precisão, escala e valor padrão do quarto parâmetro](docs/imagens/tuim-procedure.webp)

Em **Revisar definição**, compare a assinatura e o SQL antes de confirmar. Uma mudança nos parâmetros também pode afetar aplicações externas que não aparecem nas dependências do banco.

### Entender uma consulta

A view `V_ESTOQUE` reúne os produtos ativos e suas categorias. No **Editor SQL**, use **Preparar plano** para examinar a estratégia do Firebird antes de buscar os registros.

```sql
SELECT CODIGO, DESCRICAO, CATEGORIA, SALDO, MINIMO
FROM V_ESTOQUE
ORDER BY DESCRICAO;
```

![Plano com ordenação, junção por laços aninhados, varredura de CATEGORIAS e busca em PRODUTOS pelo índice FK_PRODUTOS_CATEGORIA](docs/imagens/tuim-plano.webp)

Volte a **Consulta** e pressione **Ctrl+Enter**. Nesta execução, **Resultado** trouxe 18 produtos. Em **Desempenho**, o Firebird registrou 18 leituras indexadas em `PRODUTOS` e três leituras sequenciais em `CATEGORIAS`.

![Desempenho da execução com 18 linhas retornadas, 18 leituras indexadas em PRODUTOS e três leituras sequenciais em CATEGORIAS](docs/imagens/tuim-desempenho.webp)

### Extrair metadados

Em **Visão geral → Extrair metadados**, mova `CATEGORIAS`, `PRODUTOS` e `V_ESTOQUE` para **Selecionados**. Use **Gerar script** para revisar o SQL e os avisos de dependências. Se precisar incluir registros, escolha as tabelas em **Dados das tabelas**.

![Extrator com duas tabelas e uma view selecionadas à direita e os demais objetos disponíveis à esquerda](docs/imagens/tuim-metadados.webp)

## Explorador de bancos

A página inicial autenticada abre o **Explorador de bancos**. O endereço anterior `/explorador` redireciona para `/`. Selecione **Registrar banco** e informe o nome, o servidor, a porta e o caminho completo no servidor Firebird ou um alias já definido nele. O cadastro inclui ambiente, Role, Charset e cliente Firebird.

Selecione o nome do banco para ver os detalhes do registro. A seta ao lado do nome carrega o catálogo e expande a árvore. Ao selecionar um objeto, seus detalhes abrem numa aba da conexão. Tabelas e views oferecem amostras de dados. Os painéis de estrutura e código variam conforme o tipo de objeto. Use **Ctrl+K** para filtrar a árvore. O **Editor SQL** aceita um SELECT sobre uma tabela ou view por vez, com projeção de colunas, FIRST (até 50), WHERE por igualdade ou IS NULL e ORDER BY. Os valores de filtro são parâmetros. As leituras nativas usam transações de somente leitura.

Na tela de login ou no **menu do usuário → Configurações → Aparência**, escolha entre os estilos **Cartões** e **Linha**. A opção claro ou escuro muda apenas as cores. O Tuim guarda as duas preferências separadamente.

### Plano e desempenho no Editor SQL

Em **Consulta**, use **Preparar plano** para ver como o Firebird planeja ler a amostra. A preparação consulta o catálogo e prepara a instrução sem buscar os registros do SELECT. **Plano** permite alternar entre o texto original e a árvore de operações quando o servidor fornece uma estrutura reconhecível. Use as setas para percorrer, recolher e expandir os ramos. Uma view pode mostrar junções internas. A sintaxe aceita no editor continua a mesma.

**Executar consulta** ou **Ctrl+Enter** abre **Resultado**. O plano vem da mesma instrução preparada. Alternar entre as abas não executa o SELECT novamente. Editar o SQL ou abrir outra consulta salva limpa a medição anterior.

**Desempenho** mostra o tempo de execução e obtenção da amostra no processo de consulta, sem contar a preparação, as coletas de monitoramento ou o envio ao navegador. As barras comparam leituras lógicas de registros por tabela na mesma escala. O Firebird pode ler muitos registros para ordenar e devolver uma única linha. O console solicita até uma linha adicional ao limite de `FIRST` (padrão de 50) para detectar se há mais dados. A contagem de linhas exibidas exclui essa linha extra.

Validado com Firebird 3 e usuário comum. Em cada execução o console consulta [MON$TABLE_STATS](https://firebirdsql.org/file/documentation/chunk/en/refdocs/fblangref30/fblangref-appx05-tablestats.html) e [MON$RECORD_STATS](https://firebirdsql.org/file/documentation/chunk/en/refdocs/fblangref30/fblangref-appx05-recstats.html) apenas para a transação do SELECT em sua conexão dedicada. As coletas anterior e posterior usam [transações distintas](https://firebirdsql.org/file/documentation/chunk/en/refdocs/fblangref30/fblangref30-appx05-montables.html) e consideram até 1.024 tabelas de usuário. Sem diferença atribuível, com coleta incompleta ou sem acesso, as leituras ficam indisponíveis. Não há medição de atividade física de disco. Se a resposta ultrapassar 2 MiB, a grade tem prioridade sobre os diagnósticos.

O plano depende do suporte a `IStatement.getPlanAsync` na biblioteca nativa. Quando o driver usa um bloco dinâmico para identificadores fora de ASCII, o plano do SELECT interno fica indisponível. O console não apresenta o bloco como se fosse a consulta. Para reproduzir os testes nativos no ambiente de teste Windows descrito abaixo, execute `node scripts/e2e-firebird.mjs plan`.

### Consultas salvas

No **Editor SQL → Consulta**, escreva um SELECT, abra **Consultas salvas**, informe um nome e escolha **Salvar consulta**. Cada pessoa tem uma lista privada por conexão, inclusive em conexões compartilhadas. É possível salvar até 100 consultas por banco, com nome único de até 80 caracteres e SQL de até 4.096 caracteres. Para guardar uma variação, use outro nome.

Selecione o nome para carregar o SQL. O console pede confirmação antes de substituir um rascunho alterado, limpa o resultado anterior e aguarda **Executar consulta** ou **Ctrl+Enter**. A sintaxe é verificada ao salvar. A existência da tabela ou view no catálogo atual é conferida ao executar. Os botões de renomear e excluir pedem confirmação. A exclusão remove a cópia salva e mantém o texto aberto no editor.

O console grava apenas consultas salvas explicitamente. Não há histórico automático nem cópia dos resultados ou das credenciais da conexão. O nome aparece na lista e o texto SQL fica cifrado com uma chave derivada da chave de instalação. Evite valores confidenciais no nome e no SQL. A verificação de padrões conhecidos de senhas e tokens não reconhece todo segredo que possa ser digitado como texto.

Revogar o compartilhamento bloqueia o acesso às consultas daquele banco. Se o acesso ao mesmo registro for concedido novamente, as consultas pessoais continuam disponíveis. A exclusão do registro ou da conta remove as consultas associadas.

**Atualização e reversão** — a inicialização acrescenta a tabela SQLite `console_saved_query` e seus índices, sem modificar as tabelas dos bancos Firebird. Para voltar à versão anterior, pare o console e restaure o pacote anterior. A tabela adicional pode permanecer no SQLite. Para reverter também a alteração de esquema, preserve uma cópia consistente do catálogo e da chave de instalação, depois remova exclusivamente essa tabela no catálogo local, com a aplicação parada. Essa remoção descarta as consultas salvas e os índices da tabela.

### Exportar dados da grade ou de uma consulta

Use **Exportar dados** na aba **Dados** ou em **Editor SQL → Resultado**. A prévia usa as linhas já carregadas (até 50, respeitando FIRST). Em **Dados**, o filtro da amostra também vale para a exportação e você pode marcar **Somente o registro atual**.

Para um script, escolha uma **Tabela de destino** na mesma conexão. Em **Dados** de uma tabela, ela vem pré-selecionada. Em **Resultado** escolha o destino explicitamente. Confira cada par **Origem → Destino** e os tipos. O console sugere correspondências pelo nome exato e indica a chave primária (PK).

| Formato | Marcação |
| --- | --- |
| INSERT | **I** inclui a coluna nos valores. |
| UPDATE | **U** escolhe o que alterar em SET. **W** identifica a linha em WHERE. |
| UPDATE OR INSERT | **I** inclui o valor. **M** identifica a linha em MATCHING e também exige **I**. |
| CSV | Selecione as colunas, o separador e o cabeçalho. Dispensa destino. NULL aparece como `\N` sem aspas. |

**W** e **M** exigem uma chave primária ou restrição UNIQUE completa, sem nulos ou repetições na amostra. O console verifica os metadados e os valores disponíveis, sem consultar os registros do destino para prever conflitos. Para valores sem representação SQL exata, use CSV com as colunas completas. O editor continua restrito a um SELECT de uma tabela ou view, sem aliases ou JOIN.

Revise a prévia e use **Copiar** ou **Baixar arquivo**. As duas ações revalidam o acesso. O exportador não executa o script. Os arquivos contêm os valores selecionados e devem ser tratados de acordo com as regras de acesso aos dados.

### Editor de colunas e domínios

Abra **Explorador → Tabelas → uma tabela → Colunas**. Selecione um campo para ver a definição, o autoincremento e as dependências. Em **Reordenar**, arraste uma linha ou use ↑ e ↓ sobre o nome. A proposta inclui a posição física por `ALTER COLUMN … POSITION`. Consumidores que leem os campos pela ordem podem ser afetados. O rascunho permanece em memória durante a revisão. Fechar o objeto, atualizar sua estrutura ou recarregar a página descarta o rascunho.

Em **Definição**, escolha tipo próprio ou um domínio. **Criar domínio** cria um objeto separado. Depois, vincule-o à coluna. **Editar domínio** altera a definição comum, inclusive para outros consumidores. Conclua ou descarte edições locais antes de alterar o domínio compartilhado. O filtro e as páginas de 50 itens afetam somente a visualização. O servidor considera o conjunto completo de vínculos e recusa uma revisão incompleta. Remover um padrão local pode voltar a expor o padrão herdado. Uma mudança no padrão de um campo existente vale para futuras inserções.

Em **Revisar alterações**, confira destino, versão, antes e depois, dependências e SQL. Volte ao rascunho ou digite o nome exato do destino e confirme. A revisão assinada vale por dez minutos na mesma sessão e perde a validade após reiniciar o processo. O servidor refaz a proposta a partir dos campos estruturados, confere o usuário e a role do Firebird, verifica o acesso antes do commit e aplica em transação. O texto copiado serve para conferência externa. A remoção de coluna elimina os dados desse campo e não recria chaves. Mantenha um backup verificado antes de alterar a estrutura.

- A edição requer tabela persistente, dialeto 3 e Firebird 3 a 5. O Firebird 2.5 fica bloqueado. A validação nativa desta etapa usou Firebird 3. As regras de 4 e 5 têm cobertura simulada. O servidor e as permissões da conta determinam se a operação é aceita.
- O editor recusa reduções de comprimento ou faixa, mudanças de escala, conversões entre famílias, tipos especiais e alterações incompatíveis com chaves ou dependências. `NUMERIC(12,4)` declara oito dígitos inteiros e quatro decimais. Os valores padrão são literais tipados. Tornar um campo obrigatório exige verificar nulos. Há limites de 128 edições de coluna, 256 instruções por revisão, 2 MiB de resposta e 25 segundos por operação.
- Em **Autoincremento**, a sequência pode ser criada ou reutilizada sem reinício. O trigger preenche somente IDs nulos. A previsão consulta a sequência sem avançá-la. Durante a aplicação o console solicita reserva de escrita na tabela. Outras sessões podem consumir números de uma sequência compartilhada. IDs manuais não avançam o contador. A identidade nativa é limitada a campos novos em tabelas vazias. O cálculo do início considera as regras de [sequências do Firebird 3](https://firebirdsql.org/file/documentation/chunk/en/refdocs/fblangref30/fblangref30-ddl-sequence.html) e [do Firebird 5](https://firebirdsql.org/file/documentation/chunk/en/refdocs/fblangref50/fblangref50-ddl-sequence.html).

No laboratório isolado de Windows, execute `node scripts/e2e-firebird.mjs schema` para validar as transações. Para exercitar o editor no Chromium, defina `E2E_COLUMNS=1` e execute `node scripts/e2e-firebird.mjs e2e -- --grep "editor de colunas"` depois do build. O cenário de domínio usa 2.401 campos em bancos descartáveis.

### Administração de tabelas

Na aba **Dados**, navegue pela grade ou exporte uma seleção de colunas em CSV ou SQL. A exportação inclui o registro atual ou a amostra visível, limitada a 50 registros. As views permitem consultar os dados. Para tabelas, a aba **Mestre/detalhe** usa as chaves estrangeiras do catálogo.

Em uma tabela, use os controles de **Dados** para inserir, editar ou excluir registros. A edição e a exclusão individuais exigem uma chave primária completa e uma linha que possa ser comparada integralmente. O console recusa operações com valores abreviados ou que não possam ser comparados de forma confiável. Se o registro mudou, atualize os dados antes de tentar novamente.

Com uma tabela aberta, pressione **F2** para adicionar, renomear ou remover colunas, ampliar VARCHAR, ativar ou desativar índices e triggers, criar uma view ou uma procedure de consulta a partir das colunas, esvaziar ou excluir a tabela. Revise a operação, a conexão e o nome da tabela antes de confirmar. Esvaziar ou excluir uma tabela afeta a tabela inteira, inclusive os registros fora da amostra.

A opção **Preparar log da tabela** em **F2** gera SQL para criar uma tabela de auditoria e um trigger. O script registra operação, horário, usuário Firebird e os valores anteriores e novos da chave primária, quando houver. Revise permissões, conversões de chaves, espaço e retenção antes de aplicar o arquivo com isql em uma sessão dedicada. O console apenas gera o script.

Cada alteração usa as credenciais Firebird pessoais da conexão e exige as permissões correspondentes no banco. A operação tem transação própria e confirmação explícita com o nome da tabela. O console verifica novamente o acesso antes de concluir a gravação. Em caso de falha antes da confirmação da transação, o rollback não reverte avanços de sequências nem efeitos externos ou autônomos de triggers. Se algum usuário deve apenas consultar, conceda ao respectivo usuário Firebird somente os privilégios necessários para leitura.

### Navegar pelas dependências

Abra uma tabela, view ou procedure e selecione **Dependências**. **Depende de** indica objetos usados pela origem. **Usado por** mostra quem a referencia. A lista inclui apenas vínculos diretos e também considera as chaves estrangeiras das tabelas.

Clique no nome do objeto ou use **Tab** e **Enter** para navegar na mesma conexão. O console mantém aberta a aba de origem e reutiliza a aba do destino se ela já existir. Somente destinos reconhecidos pelo catálogo com acesso confirmado aparecem como botões. Os demais vínculos são informativos. Por exemplo, em uma tabela com uma view dependente, siga **Usado por** para abrir a view e **Depende de** para voltar à tabela.

### Monitor do banco

Expanda a conexão e aguarde **Catálogo carregado**. Use **Monitor do banco** no cabeçalho do banco ou no menu **⋯** do registro. Com o banco em foco, **Shift+F10** abre o mesmo menu.

A primeira coleta ocorre ao abrir a aba. **Atualizar** inicia uma nova transação de leitura e mostra o horário da coleta em UTC. Trocar de aba ou voltar à janela revalida o acesso e preserva a última coleta. Não há consultas periódicas ao Firebird. Cada banco aberto tem seu próprio monitor.

Os cartões contam as conexões e transações que o perfil Firebird consegue ver **naquele banco**. A sessão temporária da coleta fica de fora. Uma conexão pode estar ociosa ou manter várias transações. Zero significa que o monitor não encontrou outra atividade visível para o perfil naquela coleta. O monitor não informa o total do servidor. Se o acesso falhar, as tabelas de monitoramento forem incompatíveis ou a leitura exceder 25 segundos, os contadores ficam indisponíveis até uma nova coleta bem-sucedida.

### Comparar estrutura

Expanda duas conexões e aguarde **Catálogo carregado** em cada uma. Em **Visão geral → Objetos do banco**, use **Comparar estrutura**. Também é possível abrir a opção pelo menu **⋯** da conexão ou com **Shift+F10** sobre o banco. Na aba, escolha o **Primeiro banco** e o **Segundo banco** e pressione **Comparar**. O botão **Inverter bancos** troca os lados do resultado.

O inventário considera a categoria e o nome exato do objeto. **Em ambos** indica presença, sem assegurar que as definições sejam iguais. Escolha uma **Tabela em comum** para conferir nomes e tipos das colunas lado a lado. A comparação não verifica dados, chaves, valores padrão, nulabilidade ou o código dos objetos. Nenhuma alteração é gerada ou aplicada.

O filtro **Só diferenças** mostra os objetos exclusivos de um dos bancos e, na tabela selecionada, as colunas exclusivas ou com tipos diferentes. A tabela em comum continua disponível no seletor com esse filtro ativo.

Cada comparação consulta novamente os dois catálogos autorizados. Há um limite de 1.000 nomes por categoria em cada banco. Quando a leitura é parcial, a aba informa as categorias afetadas e omite exclusividades que não podem ser comprovadas. Os bancos são consultados separadamente, sem uma transação única entre eles. Desconectar um dos bancos ou perder o acesso invalida o resultado.

**Baixar comparação** gera o arquivo de texto UTF-8 `comparacao-estrutura.txt` com a ordem dos bancos na tela. O inventário respeita a busca e **Só diferenças** e inclui todos os objetos já carregados que passam pelos filtros, mesmo antes de clicar em **Mostrar mais objetos**. O texto da busca fica fora do relatório. Se uma tabela estiver selecionada, o arquivo lista apenas as colunas exclusivas ou com tipos diferentes. Uma comparação parcial indica as categorias afetadas.

O console confirma localmente o acesso às duas conexões antes de baixar. O navegador monta o relatório a partir do resultado atual, sem consultar o Firebird novamente. Para incorporar alterações recentes, escolha **Comparar** antes de baixar. O relatório usa os nomes de exibição e omite valores reconhecidos como dados de conexão. Evite informações confidenciais nos nomes.

### Buscar em metadados

Na **Visão geral**, escolha **Ações do banco → Buscar em metadados**. A opção também fica no menu **⋯** da conexão e no atalho **Alt+Shift+F**. Digite parte do nome de um objeto ou de uma coluna e pressione **Enter**. A busca ignora diferenças entre maiúsculas e minúsculas e espaços nas extremidades. Espaços no meio do nome, `%` e `_` têm significado literal.

O console consulta o catálogo da conexão selecionada, inclusive as colunas das tabelas e views, sem ler os valores dos registros. Os 50 primeiros resultados priorizam nomes exatos e depois prefixos. Clique em uma linha ou pressione **Enter** no nome do objeto para abrir sua aba. A busca permanece disponível na conexão até você fechar a aba ou desconectar. O filtro da árvore continua independente.

### Extrair metadados

Em **Ações do banco → Extrair metadados**, filtre e selecione os objetos. Em **Dados das tabelas**, marque quais tabelas devem incluir INSERTs. **Marcar todas**, **Desmarcar todas** e **Inverter seleção** agem nas tabelas disponíveis nessa aba. Use **0 para todos os registros**, ou defina um limite inteiro por tabela. As outras tabelas podem sair apenas com a estrutura.

Use **Baixar script** para exportar dados diretamente em SQL. O navegador grava o download à medida que o console lê os registros em lotes, sem carregar o arquivo inteiro na página. Para uma seleção pequena, **Gerar script** ainda abre uma prévia; o download direto não usa as abreviações da grade. Cancele um download em andamento pelo navegador. Descarte um arquivo interrompido ou sem o marcador final `FIM DA EXPORTACAO FIREBIRD CONSOLE`. A leitura dos dados usa uma transação de consulta consistente; evite mudar a estrutura durante a exportação.

Em **Opções**, deixe o intervalo em 0 para não gerar commits por lote ou preencha N para adicionar `COMMIT WORK;` a cada N INSERTs e no último lote incompleto. Se a importação falhar, os lotes confirmados não são revertidos. O extrator não executa nada contra o destino. Confira dependências, restrições, triggers e avisos antes de importar. A opção de incluir COMMIT ao final continua separada.

Colunas calculadas e identidades GENERATED ALWAYS não são incluídas nos INSERTs. Tipos não representáveis ou valores grandes demais para um único INSERT interrompem o download para evitar uma cópia parcial silenciosa. A exportação SQL de dados exige dialeto 3 e não substitui o backup Firebird. Proteja o arquivo exportado como os dados de origem.

### Acesso e conexões

Na web, o login local, os convites por link e o MFA por aplicativo autenticador funcionam sem Google, SMTP ou conexão com um banco Firebird. No aplicativo desktop, o perfil pessoal do Administrator preserva os cadastros ao atualizar.

Na versão web, o Administrator gerencia os convites em **Convites de acesso** (`/convites`). Os links enviados aos usuários continuam a abrir `/convite` com o token de ativação no fragmento.

Cada usuário gerencia **Minhas conexões**. Ao registrar uma conexão compartilhada, o Administrator seleciona as contas de suporte que poderão vê-la. O destinatário pode guardar suas próprias credenciais Firebird. As senhas ficam cifradas no catálogo do console. Remover um registro exclui o cadastro no console e preserva o arquivo do banco.

Em **Registrar banco** ou **Editar registro**, **Testar conexão** usa os valores do formulário sem salvar o cadastro.

No menu **⋯** de um registro, escolha **Testar conexão**. O console usa o servidor, a porta, o caminho ou alias, a Role, o Charset e o perfil de cliente cadastrados. Quando há uma senha salva para o usuário atual, a tentativa começa imediatamente. Caso contrário, o formulário pede credenciais válidas apenas para aquela tentativa. O resultado aparece em um toast e a conexão de teste é encerrada.

Em **Configurações → Explorador de bancos**, o Administrator pode cadastrar perfis de cliente com o nome e o caminho da biblioteca no servidor do console. O perfil padrão procura `fbclient.dll` no Windows ou `libfbclient.so` no Linux. Use um cliente Firebird 3 ou superior da mesma arquitetura que o Node. No k3s, a biblioteca e suas dependências precisam estar disponíveis no contêiner e o pod precisa alcançar o servidor Firebird pela rede.

### Escolher o arquivo numa pasta

Na versão web, **Clientes Firebird** e **Navegação por pastas** têm salvamentos independentes. Confirme a senha do Administrator na janela de cada ação. Um perfil de cliente pode ser cadastrado com a navegação desativada.

Na web, ative **Permitir navegar pelas pastas do servidor** e salve. No aplicativo desktop, o seletor já está disponível. Em **Registrar banco** ou **Editar registro**, clique no ícone de pasta **Procurar…** em **Caminho ou alias do banco**. Se o servidor ou a porta estiverem em branco, o seletor considera `localhost` ou `3050` apenas para a navegação, sem alterar o formulário. Para um servidor remoto, digite o caminho ou alias manualmente.

O cabeçalho de **Selecionar banco de dados** indica o alcance da busca. **Unidades locais** usa as permissões do usuário que abriu o aplicativo. **Pasta autorizada** restringe a busca à pasta da instalação web.

Clique em uma pasta para entrar e digite no filtro para localizar um arquivo. Use a trilha de pastas, Alt + ↑ para subir um nível ou Alt + ← para retornar à pasta anterior. As setas, Home, End, Page Up e Page Down navegam pela lista. Marque o arquivo com clique ou Enter e confirme com **Selecionar**. O console verifica novamente o acesso e preenche o caminho, sem enviar o arquivo, abrir uma conexão ou salvar o registro. **Cancelar**, **Esc** ou o botão de fechar preservam o caminho anterior e devolvem o foco a **Procurar…**.

### Janela pessoal do Windows

Esta seção descreve o utilitário do Edge que usa o catálogo da instalação web. Para o aplicativo instalado com perfil próprio, consulte o [guia do desktop](docs/desktop.md).

Na instalação pessoal já configurada, use o terminal comum do Windows x64 com Node 24, dependências completas de desenvolvimento do projeto, Microsoft Edge e .NET Framework 4.x. Na pasta do projeto, depois de `npm.cmd run build`, execute **`npm.cmd run desktop`**. Abra com a conta do Windows que deve navegar nos arquivos. O utilitário local é compilado temporariamente com o compilador do Windows. A janela usa o diretório de dados da instalação de onde foi iniciada (padrão `data`). Se faltar o catálogo ou a chave, a abertura é recusada.

Entre novamente como Administrator e conclua o MFA da conta quando solicitado. O recurso de unidades exige uma instalação individual, sem contas de suporte ou convites pendentes. O seletor começa em **Este computador**. Mostra unidades fixas locais acessíveis, subpastas e nomes de arquivos `.fdb`, `.gdb` e `.ib`. A janela usa as permissões da conta do Windows que iniciou o processo. Para abrir o caminho via TCP, a conta do serviço Firebird também precisa de acesso a ele.

A janela privada usa um perfil temporário do Edge e um processo web próprio em porta dinâmica de 127.0.0.1. O endereço da janela não funciona em outras abas, navegadores ou proxies. Os nomes do disco são consultados por comunicação local entre processos. A ação de servidor emite uma autorização de uso único e revalida sessão, MFA, perfil e configuração antes e depois da operação. Feche a janela para encerrar. A janela não anexa à sessão de desenvolvimento da porta 3000. Use o modo web para login externo, links de convite e serviços que precisam de uma URL pública estável.

Use a janela pessoal apenas no desktop local, sem elevação. Sessões remotas detectadas, Windows Server, unidades de rede ou SUBST, caminhos UNC, junções, pontos de redirecionamento e arquivos com vários links físicos ficam de fora. Uma pasta com mais de 10 mil itens examinados ou 2 mil exibíveis excede o limite e exige o caminho manual. O limite por operação é de 10 segundos. Não use esse modo em VPS, contêineres ou máquinas compartilhadas.

Para reproduzir os testes, use `node tests/desktop-flow.mjs` com o Chromium do Playwright. No Windows, `node tests/desktop-flow.mjs --windows` exercita o Edge com diretório descartável e `.\tests\windows\local-databases.ps1` verifica o provedor nativo. Os testes simulam a raiz e os ancestrais para evitar listar arquivos da máquina.

### Navegador, instalações compartilhadas e Linux

Na primeira ativação da navegação na versão web, o console cria apenas a subpasta `bancos` dentro do seu diretório de dados. Na instalação padrão ela fica em `data/bancos`, ao lado do catálogo SQLite. Se a instalação já usa um diretório de dados próprio, a subpasta acompanha esse diretório. Desativar a navegação preserva os arquivos. O console não cria nem move bancos Firebird.

O seletor lista subpastas e arquivos `.fdb`, `.gdb` e `.ib` para conexões locais com host `localhost`, `127.0.0.1` ou `::1` e porta válida. Em instalações antigas, uma pasta local previamente autorizada continua restrita àquela pasta se for segura e acessível. O seletor rejeita raízes de volume, caminhos relativos, links e junções. Se a pasta estiver indisponível, informe o caminho exato ou um alias manualmente. O mesmo vale para servidores remotos.

No Linux, a pasta nova é criada com permissão `0700` para a conta do serviço. No k3s, o caminho pertence ao sistema de arquivos do contêiner do console. Um Firebird em outro contêiner pode enxergar outro caminho ou outro volume. Para um arquivo local, confira se o Firebird consegue abrir o caminho escolhido. Se precisar compartilhar armazenamento, monte apenas a subpasta de bancos e preserve a privacidade do diretório de dados do console.

O backup do console inclui o catálogo e a chave da instalação. Mantenha backups próprios dos bancos Firebird. Após restaurar o console em outro diretório, confira os caminhos absolutos das conexões.

## Iniciar no Windows

Estas instruções iniciam a versão web a partir do código-fonte. Os convites, o envio de e-mail, o MFA e o login pelo Google são recursos dessa edição.

Use Node.js 24 LTS (24.13 ou superior na linha 24) e npm. Para compilar o módulo nativo durante a instalação no Windows, use Python e as ferramentas de build do Visual Studio com C++ para desktop. No Linux, a compilação usa Python, make e um compilador C++. Em produção, distribua o build standalone gerado para o sistema e a arquitetura do contêiner.

No PowerShell, execute os comandos abaixo na pasta do projeto.

```powershell
npm.cmd ci --include=dev
npm.cmd run setup
npm.cmd run dev
```

O instalador pede a senha de `Administrator` duas vezes, com entrada oculta. A senha deve ter entre 12 e 128 caracteres. A instalação não traz uma senha padrão e não cria um administrador pelo navegador. Executar o instalador novamente preserva a conta existente.

Abra [o console local](http://localhost:3000), entre como `Administrator`, abra **Convites** e use **+** (Novo convite) no histórico. Informe o e-mail da pessoa para gerar o convite. Copie o link e entregue por um canal privado, ou configure o envio por e-mail no próprio painel. Se fechar a tela, a ação de copiar no histórico continua disponível enquanto o convite estiver pendente. A pessoa define o nome e a senha e entra usando seu e-mail. Em desenvolvimento, o servidor escuta apenas na máquina local. Para testar o link nessa máquina, use uma janela privativa ou outro perfil do navegador.

O convite expira em 24 horas e o token é armazenado como hash. Um convite pendente pode ser revogado. Cada convite permite uma ativação. Somente o administrador vê a lista de convites. A conta convidada recebe perfil de suporte.

## Envio de convites por e-mail

Entre como `Administrator` e abra **Configurações** no menu. Selecione a aba **Envio de e-mail**. O atalho **Configurar e-mail** no painel de convites leva à mesma tela. Ative **Permitir envio de e-mails do console** para liberar os campos. Informe o servidor SMTP, a porta, a segurança da conexão e o remetente autorizado pelo seu provedor. Configure STARTTLS (geralmente porta 587) ou TLS implícito (geralmente porta 465) conforme as instruções do provedor. Para um relay interno que aceita mensagens sem autenticação, também é possível escolher a conexão sem TLS.

Se o servidor exigir autenticação, informe o usuário e a senha SMTP. Selecione **Salvar configuração de e-mail** e confirme a senha atual do Administrator na janela que se abre. A senha SMTP é cifrada com a chave da instalação. Para mantê-la, deixe o campo em branco ao editar. Se mudar o servidor, a porta, a segurança ou o usuário, informe a senha correspondente à nova configuração.

Para interromper o envio, desligue a opção no topo e salve. O console conserva a última configuração salva, inclusive a senha SMTP, e descarta as alterações pendentes dos campos desativados.

O menu de usuário do `Administrator` mostra **Histórico de e-mail** (`/historico-email`) enquanto o envio está ativo e já houve pelo menos uma mensagem aceita pelo servidor SMTP. A página mostra tentativas dos últimos 90 dias, com destinatários mascarados. O console guarda a informação de que houve um aceite mesmo depois desse prazo. Na atualização, se nenhum registro antigo puder comprovar o aceite, a opção aparecerá após o próximo envio aceito.

Em **Convites**, escolha enviar por e-mail ao gerar o convite ou selecione o envio em um convite pendente. A confirmação de envio indica que o servidor SMTP aceitou a mensagem. Se ele a recusar, o link continua disponível para cópia e o envio pode ser tentado novamente. Os links do mesmo convite expiram juntos e permitem uma única ativação. A revogação vale para todos eles.

Antes de convidar alguém em outro computador, defina `FIREBIRD_CONSOLE_URL` com a origem HTTPS pela qual essa pessoa acessa o console. O link enviado usa essa origem. O endereço padrão `localhost` serve para testes na própria máquina.

## Autenticação em dois fatores

Em **Segurança da conta → Autenticador**, ligue **MFA da minha conta** e confirme sua senha. O navegador gera o QR localmente. Leia o QR com o aplicativo autenticador ou digite a chave manual. Informe o código de seis dígitos para concluir. A ativação encerra as sessões anteriores da conta em outros navegadores.

A chave pendente vale por cinco minutos. Use **Voltar**, **Cancelar**, **×** ou **Esc** para descartá-la. Ao iniciar outra ativação, use a nova chave.

Guarde os códigos de recuperação em um local privado e selecione **Já guardei os códigos**. Até essa confirmação, você pode recarregar a página e voltar aos códigos na mesma sessão. Cada código de recuperação permite um login.

A aba **Política de MFA** aparece para o Administrator depois que ele ativa o próprio MFA e confirma que guardou os códigos. Para exigir a verificação de todas as contas, ligue **Exigir MFA dos usuários** e confirme sua senha. A exigência também vale para quem já estava conectado. Para permitir que as pessoas desativem seus autenticadores, desligue primeiro essa exigência. Os autenticadores já configurados continuam ativos.

Se uma instalação anterior já exigia MFA e o Administrator ainda não o tinha configurado, o console continua restrito a essa configuração e à saída. Conclua a ativação com uma chave nova e guarde os códigos para voltar ao console e acessar a política.

Nos logins seguintes, entre com a senha e o código do autenticador. Se estiver sem o dispositivo, escolha **Usar código de recuperação**. Os códigos guardados também se aplicam à conta do Administrator.

## Login opcional pelo Google

O login por senha funciona desde a instalação. Para oferecer **Entrar com Google**, entre como `Administrator` e abra a aba **Configuração do Google** em **Segurança da conta**.

1. Ative **Permitir login com Google** e copie a **URI de redirecionamento** exibida no painel. No Windows, com a origem padrão, ela é `http://localhost:3000/login/google/callback`. Em produção, defina `FIREBIRD_CONSOLE_URL` com a origem HTTPS pública do console.
2. No projeto da equipe no Google Cloud, configure o consentimento para o público desejado e crie um cliente OAuth do tipo **Aplicativo da Web**. Cadastre a URI copiada entre as URIs de redirecionamento autorizadas. [Guia do Google](https://developers.google.com/identity/openid-connect/openid-connect).
3. Informe o Client ID e o Client Secret no console. Selecione **Salvar configuração do Google** e confirme a senha atual do Administrator na janela que se abre. Para desativar o login pelo Google e manter as credenciais já salvas, desligue a opção e salve. Alterações pendentes nos campos desativados serão descartadas.

O console cifra o Client Secret usando a chave da instalação. Depois de salvo, a interface mostra apenas que há um segredo cadastrado. Deixe o campo vazio para mantê-lo ou informe outro segredo para substituí-lo. Alterações entram em vigor ao salvar e invalidam fluxos Google em andamento.

Cada pessoa precisa ter ativado sua conta do console. Um convite pendente continua disponível para ativação pelo link privado. No primeiro acesso pelo Google, uma conta de suporte pode ser identificada pelo mesmo e-mail verificado do Gmail ou Google Workspace. A partir do vínculo, o console reconhece o identificador estável da conta Google. Para usar outra identidade Google ou vincular a conta `Administrator`, entre com a senha local e use **Vincular conta Google** na aba **Conta Google** de **Segurança da conta**.

O console aplica o mesmo MFA ao login por Google e por senha. Uma conta com autenticador ativo pode concluir o acesso com TOTP ou código de recuperação. Se o Administrator exigir MFA de uma conta ainda sem autenticador, o console a encaminha ao cadastro antes de liberar as operações.

O retorno do Google é recebido em um Route Handler do servidor. Em um proxy de produção, registre esse caminho sem a query string. O console pede somente identidade e e-mail e descarta os tokens do provedor ao concluir o login.

## Organização

| Pasta | Responsabilidade |
| --- | --- |
| `src/actions` | Server Functions para consulta de estado, login, logout e convites. |
| `src/lib/action-result.ts` | Classe `AppError`, códigos permitidos e união serializável `ActionResult<T>`. |
| `src/server` | Better Auth, SQLite, sessões, limites de tentativas e regras do domínio. |
| `src/components/ui` | Componentes locais que encapsulam a biblioteca CM, tema e avisos. |
| `src/components/panels` | Painéis de instalação pendente, login, ativação, administração e suporte. |
| `src/app` | Layout e rotas do Next.js que compõem os painéis. |

A interface chama uma função de `src/actions` e trata `result.ok`. Erros de negócio retornam um código e uma mensagem segura em desenvolvimento e em produção. Uma falha inesperada retorna uma mensagem genérica com uma referência que também aparece no log do servidor. Falhas de transporte têm tratamento próprio na interface. Os campos da requisição e as exceções brutas não fazem parte do retorno de erro.

## Dados da instalação

O console usa SQLite em `data/console.sqlite` e uma chave em `data/installation.key`. Proteja a pasta com as permissões da conta que executa o serviço. A pasta está no `.gitignore`. Dados de testes automatizados ficam separados.

Para fazer uma cópia com o serviço em execução, use `npm.cmd run backup -- <pasta-nova>`. Escolha um local privado, fora da árvore do projeto, cujo diretório pai já exista. O comando usa a API de backup do SQLite, verifica a integridade do catálogo e inclui a chave de instalação. Ele recusa sobrescrever uma cópia existente.

Para restaurar, pare o console e copie os dois arquivos do backup para uma pasta vazia, com acesso restrito à conta do serviço. Aponte `FIREBIRD_CONSOLE_DATA_DIR` para essa pasta, inicie o console e valide o login. Mantenha a pasta original intacta até terminar a conferência. A restauração recupera também o estado dos convites e sessões na data da cópia.

O desenvolvimento local não precisa de arquivo `.env`. Para um endereço diferente de `http://localhost:3000`, configure a origem em `FIREBIRD_CONSOLE_URL` para a CLI e para o processo web. O diretório persistente pode ser definido em `FIREBIRD_CONSOLE_DATA_DIR`. Com o servidor empacotado, `FIREBIRD_CONSOLE_BIND_ADDRESS` controla a interface de rede e `PORT` controla a porta. Em um servidor compartilhado, publique atrás de HTTPS.

## Verificar

```powershell
npm.cmd run check:architecture
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npx.cmd playwright install chromium
npm.cmd run test:e2e
```

Os testes de navegador usam bancos descartáveis em `.test-data/`, sete portas locais consecutivas e uma senha de teste gerada para a execução. O projeto `catalogo-revogacao` tem um SQLite próprio porque revogar o compartilhamento também remove as credenciais da conexão. Ao rodar apenas o catálogo, inclua `--project=catalogo --project=catalogo-revogacao` para cobrir os dois contextos. O cenário Google simula o consentimento e a troca de tokens com chaves de teste. O cenário de e-mail recebe as mensagens em um relay local descartável. O cenário do Explorador usa uma pasta temporária e registros de teste. Para executar o build verificado, use `npm.cmd start`.

## Próximos marcos

A validação nativa usa Firebird 3 no Windows. O ensaio da imagem Linux e da restauração em um volume do k3s continua pendente.

### Ensaiar o catálogo com Firebird 3 no Windows

Após o build, use `node scripts/e2e-firebird.mjs catalog` para verificar o catálogo nativo, `node scripts/e2e-firebird.mjs mutation` para testar alterações e rollback, `node scripts/e2e-firebird.mjs metadata` para extrair e recriar os objetos em uma base vazia e `node scripts/e2e-firebird.mjs e2e` para os cenários de navegador. Execute um comando por vez. O script usa os binários do Firebird 3 x64 e o modelo vazio de segurança da instalação, inicia um serviço separado em loopback e descarta os bancos de teste ao terminar. Para outro diretório de instalação, defina `E2E_FB3_RUNTIME`.

## Capturas de referência

Algumas capturas desta documentação mostram a marca anterior. Os nomes técnicos do projeto foram mantidos para preservar a compatibilidade das instalações existentes.

- [Painel de convites](docs/imagens/firebird-console-painel.png)
- [Explorador em tema claro](docs/imagens/workspace-claro.png)
- [Menu da conexão em tema escuro](docs/imagens/workspace-escuro.png)
- [Formulário de cadastro de conexão](docs/imagens/cadastro-conexao-firebird.png)
