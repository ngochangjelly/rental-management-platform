const path = require("path");
const fs = require("fs");
const webpack = require("webpack");
const HtmlWebpackPlugin = require("html-webpack-plugin");
const CopyWebpackPlugin = require("copy-webpack-plugin");

// Helper to load simple .env variables for frontend injection
const loadEnv = () => {
  const envPath = path.resolve(__dirname, ".env");
  if (!fs.existsSync(envPath)) return {};

  const envContent = fs.readFileSync(envPath, "utf8");
  const env = {};

  envContent.split("\n").forEach(line => {
    const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
    if (match) {
      const key = match[1];
      let value = match[2] || "";
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.substring(1, value.length - 1);
      } else if (value.startsWith("'") && value.endsWith("'")) {
        value = value.substring(1, value.length - 1);
      }
      env[key] = value;
    }
  });
  return env;
};

const envVars = loadEnv();

module.exports = {
  mode: "development",
  entry: {
    dashboard: "./src/js/dashboard.js",
    login: "./src/js/login.js",
    "investor-management": "./src/js/investor-management.js",
    "create-contract": "./src/js/create-contract.js",
    "company-create-contract": "./src/js/company-create-contract.js",
  },
  output: {
    path: path.resolve(__dirname, "dist"),
    filename: "js/[name].[contenthash].js",
    chunkFilename: "js/[name].[contenthash].js",
    clean: true,
    publicPath: "/",
  },
  optimization: {
    splitChunks: {
      chunks: "all",
      cacheGroups: {
        // docx.js — only used for contract document generation (~800KB)
        docx: {
          test: /[\\/]node_modules[\\/]docx[\\/]/,
          name: "vendors-docx",
          priority: 40,
        },
        // canvg — only used for canvas/SVG rendering (~500KB)
        canvg: {
          test: /[\\/]node_modules[\\/]canvg[\\/]/,
          name: "vendors-canvg",
          priority: 40,
        },
        // i18next — shared across entry points
        i18next: {
          test: /[\\/]node_modules[\\/]i18next/,
          name: "vendors-i18next",
          priority: 30,
        },
        // All other node_modules
        vendors: {
          test: /[\\/]node_modules[\\/]/,
          name: "vendors",
          priority: 10,
          reuseExistingChunk: true,
        },
      },
    },
  },
  module: {
    rules: [
      {
        test: /\.js$/,
        exclude: /node_modules/,
        use: {
          loader: "babel-loader",
          options: {
            presets: ["@babel/preset-env"],
          },
        },
      },
      {
        test: /\.css$/i,
        use: ["style-loader", "css-loader"],
      },
    ],
  },
  plugins: [
    // Dashboard page
    new HtmlWebpackPlugin({
      template: "./src/dashboard.html",
      filename: "dashboard.html",
      chunks: ["dashboard"],
      inject: "body",
    }),
    // Login page
    new HtmlWebpackPlugin({
      template: "./public/login.html",
      filename: "login.html",
      chunks: ["login"],
      inject: "body",
    }),
    // Index page (redirect to login)
    new HtmlWebpackPlugin({
      template: "./public/index.html",
      filename: "index.html",
      chunks: [],
      inject: false,
    }),
    // Investor Management page
    new HtmlWebpackPlugin({
      template: "./public/investor-management.html",
      filename: "investor-management.html",
      chunks: ["investor-management"],
      inject: "body",
    }),
    // Public contract creation page (no auth required)
    new HtmlWebpackPlugin({
      template: "./src/create-contract.html",
      filename: "create-contract.html",
      chunks: ["create-contract"],
      inject: "body",
      title: "Tạo Hợp Đồng – Rental Hub",
      company: false,
    }),
    // Same form for Brothers Living Residences as landlord, with its own contract template
    new HtmlWebpackPlugin({
      template: "./src/create-contract.html",
      filename: "company-create-contract.html",
      chunks: ["company-create-contract"],
      inject: "body",
      title: "Tạo Hợp Đồng – Brothers Living Residences",
      company: true,
    }),
    // Copy static assets
    new CopyWebpackPlugin({
      patterns: [
        {
          from: "public",
          to: "",
          globOptions: {
            ignore: [
              "**/index.html",
              "**/login.html",
              "**/investor-management.html",
              "**/dashboard.html",
              "**/404.html",
              "**/js/**",
            ],
          },
        },
        {
          from: "locales",
          to: "locales",
        },
      ],
    }),
    // Inject environment variables
    new webpack.DefinePlugin({
    }),
  ],
  devServer: {
    static: {
      directory: path.join(__dirname, "dist"),
    },
    host: "0.0.0.0", // Allow access from network
    port: 3000,
    open: true,
    hot: true, // Enable hot module replacement
    liveReload: true, // Enable live reload
    historyApiFallback: {
      rewrites: [
        { from: /^\/$/, to: "/index.html" },
        { from: /^\/dashboard/, to: "/dashboard.html" },
        { from: /^\/login/, to: "/login.html" },
        { from: /^\/investor-management/, to: "/investor-management.html" },
        { from: /^\/bill-upload/, to: "/bill-upload.html" },
        { from: /^\/create-contract/, to: "/create-contract.html" },
        { from: /^\/company-create-contract/, to: "/company-create-contract.html" },
      ],
    },
    proxy: [
      {
        context: ["/api"],
        target: "http://localhost:3001",
        changeOrigin: true,
        secure: false,
        logLevel: "debug",
        // Don't parse binary responses (images, PDFs, etc.)
        onProxyRes: (proxyRes, req, res) => {
          // Allow binary content to pass through without modification
          if (req.url.includes("/image-proxy/")) {
            proxyRes.headers["content-type"] =
              proxyRes.headers["content-type"] || "application/octet-stream";
          }
        },
      },
    ],
    // Preserve client state during HMR
    client: {
      overlay: {
        errors: true,
        warnings: false,
        runtimeErrors: (error) => {
          if (/Failed to connect to MetaMask/i.test(error.message)) return false;
          // Benign browser warning, not a real crash
          if (/ResizeObserver loop/i.test(error.message)) return false;
          return true;
        },
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      "@components": path.resolve(__dirname, "src/js/components"),
    },
  },
};
