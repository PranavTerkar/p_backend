const User = require("../models/userSchema") 

const getAllUsers = async () => {
    return await User.find();; 
}; 

const createUser = async (data) => {
    return await User.create(data); 
}

module.export = {getAllUsers, createUser}


