# Tuim Firebird Studio para desktop

## Janela e atualização

A janela usa um mínimo de **1024 × 700 pixels lógicos**. Quando a área útil é menor em um dos eixos, o limite nesse eixo acompanha o espaço disponível. O Tuim recalcula esses limites ao trocar de monitor ou alterar a escala do sistema. A resolução, o zoom e o comportamento responsivo da versão web permanecem independentes.

Para atualizar a R3, feche o aplicativo e execute o instalador do Tuim com a mesma conta do sistema operacional. Preserve a pasta sugerida para a instalação existente. No Windows, o nome visível muda no aplicativo, nos atalhos e na lista de programas. O nome interno `Firebird Console.exe`, o identificador do aplicativo, a chave de registro e o perfil em `%APPDATA%\Firebird Console` continuam os mesmos. No Linux, instale o novo arquivo `.deb` sobre o pacote `firebird-console`. O perfil também conserva o diretório anterior sob `$XDG_CONFIG_HOME` ou `~/.config`.

## Ícones

A marca e o ícone da aba acompanham a paleta escolhida no Tuim. A janela Electron também usa as artes locais. O ícone fixo do instalador, dos atalhos e do lançador usa a versão escura. O sistema operacional pode manter um ícone em cache.

Os arquivos `src/components/ui/tuim-claro.png` e `tuim-escuro.png` são as duas artes em 256 × 256 px. O arquivo `public/favicon.ico` contém a versão escura em 16, 24, 32, 48, 64, 128 e 256 px. O empacotador confere se a maior imagem do ICO corresponde à arte escura.

## Primeiro acesso

O Electron inicia um perfil individual em `app.getPath("userData")/profile`. O instalador não importa a conta web nem preenche senha. Na primeira abertura, crie uma senha de 12 a 128 caracteres para **Administrator**. Use essa senha para entrar. Guarde-a em local seguro. Esta edição não oferece recuperação por e-mail. A exclusão do perfil apaga as configurações locais.

A janela permite registrar bancos pessoais e escolher arquivos locais. Defina o cliente Firebird em **Configurações → Explorador de bancos** caso a biblioteca padrão não seja encontrada. Use uma biblioteca x64 Firebird 3 ou superior compatível com o servidor. O pacote inclui o Node e o driver nativo do console. A biblioteca do cliente e o serviço Firebird ficam a cargo da instalação local. Para servidores remotos, informe o alias ou o caminho que o serviço consegue acessar. Listar um nome com a conta do sistema operacional não garante que o serviço possa abrir o arquivo.

No registro de uma conexão, a pasta ao lado de **Caminho ou alias do banco** abre o seletor local. Os campos vazios de servidor e porta continuam vazios após a seleção. Para um servidor remoto, informe o caminho manualmente. **Testar conexão** usa os campos atuais, sem salvar. Ao editar, uma senha salva pode ser usada apenas para o mesmo servidor, porta, banco, cliente e usuário. A opção de remoção impede o uso dessa senha no teste. As alterações são persistidas apenas ao salvar.

## Separação de ambientes

- O processo principal lança uma instância privada do Next em porta aleatória de 127.0.0.1. Cada solicitação passa pelo canal da janela. O identificador de transporte é novo a cada execução. Ele não vai para os argumentos do programa. Uma aba que chega ao mesmo endereço sem o identificador recebe uma recusa.
- O processo servidor define o modo Electron antes de carregar a aplicação. As ações verificam o modo no servidor e a sessão aceita apenas a identidade Administrator. A configuração inicial exige a origem local, recusa uma segunda inicialização e não cria sessão automaticamente. Google, SMTP, convites, recuperação, segurança, MFA, histórico de e-mail e compartilhamento não estão disponíveis nessa edição.
- O renderizador opera em sandbox, com isolamento de contexto e sem integração Node. O preload expõe apenas o método de seleção de arquivo. O servidor revê a autorização antes e depois de cada operação. A [documentação de segurança do Electron](https://www.electronjs.org/docs/latest/tutorial/security) orienta as opções de isolamento da janela.
- O modo web e o lançador anterior continuam independentes. A janela instalada cria um perfil novo. A instalação web mantém as regras de acesso, compartilhamento de conexões, configurações de serviço e recuperação que já utilizava.
- Para preservar o perfil, feche o aplicativo antes de atualizar. A senha, a chave e o catálogo ficam separados dos binários. Não copie apenas o SQLite para outro computador nem coloque material do perfil no pacote.

## Montagem de uma versão

Trabalhe em uma cópia limpa do projeto, sem `.env`, dados ou perfis de desenvolvimento. Instale as dependências do projeto, use Node 24 x64, confira os testes e execute `npm.cmd run build`. Não empacote o diretório do projeto.

### Windows x64

Prepare uma pasta de ferramentas externa com o [Electron 45.7.0](https://github.com/electron/electron/releases/tag/v45.7.0) extraído em `electron`, preservando o arquivo `version`. Confira o SHA-256 do ZIP oficial. Para a montagem em Windows, use `resedit@2.0.3` e sua dependência `pe-library` em `node_modules` nessa pasta. A geração do instalador utiliza o [NSIS 3.0.4.1](https://github.com/electron-userland/electron-builder-binaries/releases/tag/nsis-3.0.4.1) e o compilador Framework64 do Windows para o utilitário local. Exemplo com pastas externas ao projeto e destino novo, a partir da raiz do projeto.

Desde a revisão 2, o instalador sugere `%LOCALAPPDATA%\FBC` para novas instalações. Se o caminho exceder o limite, sugere `%USERPROFILE%\FBC`. Uma instalação registrada continua usando a pasta anterior. O limite de tamanho é calculado a partir do caminho mais longo do pacote. O assistente valida antes de começar a instalar e repete as verificações antes de gravar. O perfil do aplicativo fica separado.

```powershell
node scripts/electron/prepare-windows.mjs ..\aplicativo ..\ferramentas
node tests/electron-flow.mjs "..\aplicativo\Firebird Console.exe" ..\evidencias
& .\scripts\electron\build-installer.ps1 -Payload ..\aplicativo -MakeNsis ..\ferramentas\nsis\Bin\makensis.exe -Output ..\Tuim-Firebird-Studio-0.1.2-windows-x64.exe
node tests/electron-flow.mjs ".test-data\electron-install-qa0001\Firebird Console.exe" ..\teste-instalação ..\Tuim-Firebird-Studio-0.1.2-windows-x64.exe
python -B tests/windows/installer-wizard.py ..\Tuim-Firebird-Studio-0.1.2-windows-x64.exe ..\teste-assistente
python -B tests/windows/installer-wizard.py ..\Tuim-Firebird-Studio-0.1.2-windows-x64.exe ..\teste-padrao --default-only
```

O teste com Node exige um diretório de instalação vazio com o prefixo reservado. Para testar a atualização a partir da R3, acrescente o caminho do instalador R3 depois do caminho do instalador do Tuim. O teste instala a versão antiga primeiro, configura o perfil e confere os dados após a atualização. As duas instalações silenciosas em modo de teste não criam atalhos, não registram o produto no Windows e não iniciam o programa automaticamente. O teste abre diretamente o executável instalado com um perfil temporário separado. Os testes gráficos com Python 3.11 ou mais recente usam o mesmo EXE em modo `/TESTISOLADO`, com destino novo dentro de uma pasta temporária, sem atalhos, registro do produto ou abertura automática. O primeiro confere o aviso e a correção na mesma página. O segundo aceita a sugestão sem editar. Para testar o registro do produto e a abertura automática fora do modo de teste, use uma conta descartável do Windows.

### Linux amd64

Use Linux com Python 3.12, g++, dpkg-deb, as fontes da dependência nativa em `node_modules` e ambiente gráfico para o teste. O processo parte das pastas sanitizadas `resources/app` e `resources/web`. O empacotador troca as bibliotecas específicas do Windows, verifica as versões, compila o driver para Linux e prepara o pacote Debian.

```sh
python3 scripts/linux/build_deb.py --resources ../aplicativo/resources --cache ../cache-linux --out ../saída
```

Execute a conferência de conteúdo e o teste gráfico de abertura em um perfil descartável, sem executar o console como root. A configuração da senha ocorre no primeiro lançamento pelo usuário. O pacote não pede senha durante a instalação. Para atualizar, instale a nova versão pelo gerenciador de pacotes e preserve o diretório do usuário.
