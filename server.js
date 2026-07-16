const app = require("./src/app")
const connectDb = require("./src/configs/db")

const PORT = process.env.PORT || 3000;

const startServer = async () => {
    
    await connectDb(); 
    app.listen(PORT, () => {
        console.log(`Server running on port ${PORT}`);
    });
}

startServer();