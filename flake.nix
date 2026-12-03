{
  description = "Daybreak Tech - Automated daily tech news broadcast studio";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs = { self, nixpkgs }:
    let
      supportedSystems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
        "x86_64-darwin"
      ];
      forAllSystems = f:
        nixpkgs.lib.genAttrs supportedSystems (system:
          let
            pkgs = import nixpkgs { inherit system; };
          in
          f pkgs system);
    in
    {
      devShells = forAllSystems (pkgs: _system:
        let
          lib = pkgs.lib;
          nodePkg = pkgs.nodejs_24 or pkgs.nodejs_22;
          linuxLibPath = lib.makeLibraryPath [
            pkgs.stdenv.cc.cc.lib
            pkgs.zlib
          ];
        in
        {
          default = pkgs.mkShell {
            packages = with pkgs; [
              nodePkg
              python3
              pkg-config
              curl
            ];

            shellHook = ''
              ${lib.optionalString pkgs.stdenv.isLinux ''
                export LD_LIBRARY_PATH="${linuxLibPath}''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
              ''}
              export ONNXRUNTIME_NODE_INSTALL_CUDA="''${ONNXRUNTIME_NODE_INSTALL_CUDA:-skip}"
              echo "Daybreak Tech Nix dev environment ready (node $(node --version))"
              echo "  1. cp -n .env.example .env  # set GEMINI_API_KEY"
              echo "  2. npm install              # once, if node_modules is missing"
              echo "  3. npm run dev              # starts studio on http://localhost:3000"
            '';
          };
        });

      apps = forAllSystems (pkgs: _system:
        let
          lib = pkgs.lib;
          nodePkg = pkgs.nodejs_24 or pkgs.nodejs_22;
          linuxLibPath = lib.makeLibraryPath [
            pkgs.stdenv.cc.cc.lib
            pkgs.zlib
          ];
          runner = pkgs.writeShellApplication {
            name = "daybreak-tech";
            runtimeInputs = with pkgs; [
              nodePkg
              python3
              pkg-config
            ];
            text = ''
              ${lib.optionalString pkgs.stdenv.isLinux ''
                export LD_LIBRARY_PATH="${linuxLibPath}''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
              ''}
              export ONNXRUNTIME_NODE_INSTALL_CUDA="''${ONNXRUNTIME_NODE_INSTALL_CUDA:-skip}"
              if [ ! -d node_modules ]; then
                echo "Installing npm dependencies in $(pwd)..."
                npm install
              fi
              if [ "''${DAYBREAK_MODE:-dev}" = "prod" ]; then
                if [ ! -d dist ]; then
                  npm run build
                fi
                NODE_ENV=production exec npm run start
              else
                exec npm run dev
              fi
            '';
          };
          fhsEnv = pkgs.buildFHSEnv {
            name = "daybreak-tech-fhs";
            targetPkgs = p: with p; [
              (p.nodejs_24 or p.nodejs_22)
              stdenv.cc.cc.lib
              zlib
              python3
              pkg-config
              curl
            ];
            runScript = "bash";
          };
          fhsApp = lib.optionalAttrs pkgs.stdenv.isLinux {
            fhs = {
              type = "app";
              program = "${fhsEnv}/bin/daybreak-tech-fhs";
            };
          };
        in
        {
          default = {
            type = "app";
            program = "${runner}/bin/daybreak-tech";
          };
        } // fhsApp);
    };
}
